import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { rotate } from '../../geo/linear.js';
import { enuToThree } from '../../geo/three-frame.js';
import { validateTerrainGrid } from '../terrain/lattice.js';
import { makkahRoadMask } from '../landmarks/makkah-road-mask.js';
import type { BridgeStructuralStyle, RoadGraph } from './model.js';
import { roadCellKey } from './kernel.js';
import { ROAD_MATERIAL_MODE, ROAD_STYLE_VERSION, SETT_FRONTAGE_STYLE, roadAppearanceMode } from './surface-style.js';
import { roadFootprints, collectRoadCrossings, footprintFrame, FOOTPRINT_LIMITS, metricAt } from './footprint.js';
import type { RoadFootprint } from './footprint.js';
import { railFootprints } from './rail-footprint.js';
import type { RoadSurfaceStyle } from './surface-style.js';
import { cross2, signedArea, partitionConvex, intersectConvex } from './convex.js';
import type { Point2, ConvexPolygon } from './convex.js';
import type { StreetCrossingMarking, StreetDetailsOptions } from './street-layout.js';
import { approachContactFootprint } from './approach-contact.js';
import type { HeightTriangle, RoadApproachTriangle } from './approach-contact.js';

export const ROAD_SURFACE_LIMITS = Object.freeze({ maxVertices: 24000, maxTriangles: 24000, maxTrianglePieces: 192,
  maxOperations: 150000, maxBytes: 2 * 1024 * 1024, residentBytes: 8 * 1024 * 1024 });
export interface RoadSurfaceBridge {
  readonly key: string;
  readonly kind: BridgeStructuralStyle;
  readonly use: 'road' | 'pedestrian' | 'rail';
  readonly openFraction: number;
}
export interface RoadSurfacePacket {
  readonly schema: 'zerana-road-surface-v2';
  readonly styleVersion: typeof ROAD_STYLE_VERSION;
  readonly cellKey: string;
  readonly terrainSourceId: string;
  readonly surfaceAuthority: 'visual-on-terrain';
  readonly widthAuthority: 'estimated-horizontal-meters' | 'survey-with-fallback';
  readonly positions: Float32Array; readonly normals: Float32Array;
  readonly colors: Float32Array; readonly uvs: Float32Array;
  /** Path axes (linear or radial at an unpaved join), plus material detail mode. */
  readonly paintCoordinates: Float32Array;
  readonly indices: Uint16Array;
  /** Raised pavement/ramp triangles, in the same frame and vertex buffer. */
  readonly walkableIndices: Uint16Array;
  readonly bridges?: { readonly keys: readonly string[]; readonly triangleCount: number;
    readonly structures?: readonly RoadSurfaceBridge[] };
  readonly buildingShellTriangles?: number;
  readonly triangleCount: number; readonly primitiveCount: number;
  readonly junctionCount: number; readonly estimatedWidthCount: number;
  readonly sourceTiles: readonly string[];
}
export function roadSurfaceBytes(p: RoadSurfacePacket): number {
  return p.positions.byteLength + p.normals.byteLength + p.colors.byteLength + p.uvs.byteLength +
    p.paintCoordinates.byteLength + p.indices.byteLength + p.walkableIndices.byteLength +
    p.sourceTiles.reduce((n, s) => n + 48 + s.length * 2, 0) +
    (p.bridges?.keys.reduce((n,key)=>n+40+key.length*2,64)??0) +
    (p.bridges?.structures?.reduce((n, bridge) => n + 80 + 2 * (bridge.key.length + bridge.kind.length + bridge.use.length), 0) ?? 0) + 1024;
}
/** Build a disjoint planar arrangement INSIDE each terrain triangle. Interpolate
 * actual position/normal buffers using barycentric weights, not a second DEM.
 * The carriageway stays coplanar with committed terrain. Street details raise
 * pavement and bevels using the same clipped footprints for rendering and collision.
 * Bridge and ramp tops reserve their near-ground overlap in this arrangement. */
export function buildRoadSurface(graph: RoadGraph, t: TerrainCellPacket,
  dryPanels?: ReadonlyMap<number, readonly ConvexPolygon[]>, street?: StreetDetailsOptions,
  approachSurfaces: readonly RoadApproachTriangle[] = []): RoadSurfacePacket {
  validateTerrainGrid(t.id, t.subdivisions);
  const n = t.subdivisions, scale = n * 2 ** t.id.level;
  const gridX = (u: number) => u * scale - t.id.x * n;
  const gridY = (v: number) => v * scale - t.id.y * n;
  const gridPoint = (p: Point2): Point2 => [gridX(p[0]), gridY(p[1])];
  const crossings = street ? street.crossings ?? collectRoadCrossings(graph, t.id, street.crossingPoints) : [];
  const surveyed=street?.surveyed??[];
  const roads = roadFootprints(graph, t.id, street && {...street, crossings});
  const {near, overlaps} = footprintFrame(t.id, false);
  const rails = railFootprints(graph, near, overlaps, metricAt);
  const toGridFootprint = (f: RoadFootprint) => ({...f, polygon: f.polygon.map(gridPoint)});
  const frontages:RoadFootprint[]=[];
  for(const [index,ring] of (street?.settFrontages??[]).entries()){
    const polygon=ring.map(near);
    const x=polygon.map(p=>p[0]),y=polygon.map(p=>p[1]);
    if(!overlaps([Math.min(...x),Math.min(...y)],[Math.max(...x),Math.max(...y)]))continue;
    // The frontage follows the wall direction, which can differ on either
    // side of the road. The terrain arrangement requires a CCW clip.
    const area=signedArea(polygon);
    if(area===0)continue;
    frontages.push({key:`sett-frontage/${index}`,polygon:area>0?polygon:polygon.reverse(),style:SETT_FRONTAGE_STYLE});
  }
  // Frontages occupy the remaining terrain between the carriageway and the wall.
  const primitives = [...surveyed, ...roads, ...rails.filter(f => f.style.paintMode === ROAD_MATERIAL_MODE.ballast), ...frontages].map(toGridFootprint);
  const steel = rails.filter(f => f.style.paintMode === ROAD_MATERIAL_MODE.steelRail).map(toGridFootprint);
  const primitiveCount = primitives.length + steel.length;
  if (primitiveCount > FOOTPRINT_LIMITS.maxPrimitives) throw new Error('ROAD_SURFACE_PRIMITIVE_BUDGET');
  let operations = 0;
  const countOperation = (): void => {
    if (++operations > ROAD_SURFACE_LIMITS.maxOperations) throw new Error('ROAD_SURFACE_OPERATION_BUDGET');
  };
  const binPolygon = (p: readonly (Point2 | HeightTriangle[number])[], add: (bin: number) => void): void => {
    const minX = Math.max(0, Math.floor(Math.min(...p.map(v => v[0]))));
    const maxX = Math.min(n - 1, Math.floor(Math.max(...p.map(v => v[0]))));
    const minY = Math.max(0, Math.floor(Math.min(...p.map(v => v[1]))));
    const maxY = Math.min(n - 1, Math.floor(Math.max(...p.map(v => v[1]))));
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) add(y * n + x);
  };
  const bins: number[][] = Array.from({ length: n * n }, () => []);
  for (const [index, primitive] of primitives.entries()) binPolygon(primitive.polygon, bin => bins[bin]!.push(index));
  const steelBins: (typeof steel)[] = [];
  for (const strip of steel) binPolygon(strip.polygon, bin => (steelBins[bin] ??= []).push(strip));
  const reservedBins: ConvexPolygon[][] = [];
  if (t.altitudeAuthority === 'preview-only') for (const outline of makkahRoadMask(t.id)) {
    const polygon=outline.map(gridPoint);
    binPolygon(polygon, bin=>{
      if (bins[bin]!.length || steelBins[bin]) (reservedBins[bin]??=[]).push(polygon);
    });
  }
  const crossingBins: StreetCrossingMarking[][] = [];
  for (const mark of crossings) {
    const gridMark = {...mark, polygon: mark.polygon.map(gridPoint)};
    binPolygon(gridMark.polygon, bin => (crossingBins[bin] ??= []).push(gridMark));
  }
  if (approachSurfaces.length > ROAD_SURFACE_LIMITS.maxTriangles) throw new Error('ROAD_SURFACE_TRIANGLE_BUDGET');
  const approachBins: HeightTriangle[][] = [];
  const toGrid = ([u, v, upMeters]: RoadApproachTriangle[number]): HeightTriangle[number] =>
    [gridX(u), gridY(v), upMeters];
  for (const [a, b, c] of approachSurfaces) {
    const approach: HeightTriangle = [toGrid(a), toGrid(b), toGrid(c)];
    binPolygon(approach, bin => {
      if (!bins[bin]!.length && !steelBins[bin]) return;
      countOperation();
      (approachBins[bin] ??= []).push(approach);
    });
  }
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uvs: number[] = [], paint: number[] = [];
  const indices: number[] = [], walkableIndices: number[] = [], vertices = new Map<string, number>();
  const budget=street?.roadAndColliderBudgetBytes??Infinity;
  const tuple = new Float32Array(14);
  const tupleBits = new Uint32Array(tuple.buffer);
  const mercatorPoint = ([x, y]: Point2): Point2 => [(x + t.id.x * n) / scale, (y + t.id.y * n) / scale];
  const localUp = ([u, v]: Point2) => {
    const {longitudeRad: lon, latitudeRad: lat} = unprojectMercator({u, v: Math.max(0, Math.min(1, v))});
    return enuToThree(rotate(t.anchor.ecefToEnu,
      [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]));
  };
  const terrainWeights = (x: number, y: number, half: number, p: Point2): readonly [number, number, number] => {
    const dx = p[0] - x, dy = p[1] - y;
    return half === 0 ? [1 - dx - dy, dy, dx] : [1 - dy, 1 - dx, dx + dy - 1];
  };
  const terrainVertices = (x: number, y: number, half: number): readonly [number, number, number] => {
    const a = y * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
    return half === 0 ? [a, c, b] : [b, c, d];
  };
  // Most of a surveyed sidewalk or avenue consists of uncut grid faces.
  // Cache only integer vertices with the exact same material projection.
  const gridVertices=new Map<RoadSurfaceStyle,Map<number,number>>();
  const emit = (polygon: ConvexPolygon, x: number, y: number, half: number, style: RoadSurfaceStyle,
    projection: RoadFootprint['paintProjection'], heightAt: RoadFootprint['heightAt'], visualLift = 0): void => {
    if (signedArea(polygon) <= 1e-18) return;
    const ids = terrainVertices(x, y, half);
    const vertex = (p: Point2): number => {
      const gridKey=style.widthProvenance==='surveyed'&&style.paintMode!==4&&
        Number.isInteger(p[0])&&Number.isInteger(p[1]) ? p[1]*(n+1)+p[0] : -1;
      if(gridKey>=0){
        const cached=gridVertices.get(style)?.get(gridKey);
        if(cached!==undefined)return cached;
      }
      const weights = terrainWeights(x, y, half, p);
      if (weights.some(w => w < -1e-8 || w > 1 + 1e-8)) throw new Error('ROAD_SURFACE_OUTSIDE_TRIANGLE');
      const pos = [0, 0, 0], normal = [0, 0, 0];
      for (let axis = 0; axis < 3; axis++) for (let i = 0; i < 3; i++) {
        pos[axis]! += t.positions[ids[i]! * 3 + axis]! * weights[i]!;
        normal[axis]! += t.normals[ids[i]! * 3 + axis]! * weights[i]!;
      }
      const uv = mercatorPoint(p), [u, v] = uv;
      if (visualLift) {
        const up = localUp(uv);
        for (let axis = 0; axis < 3; axis++) pos[axis]! += visualLift * up[axis]!;
      }
      if (heightAt) {
        const height = heightAt(uv), up = localUp(uv);
        for (let axis = 0; axis < 3; axis++) pos[axis]! += height * up[axis]!;
        const [mx, my] = metricAt([u, v]), dx = .015 / mx, dy = .015 / my;
        normal[0]! -= (heightAt([u + dx, v]) - heightAt([u - dx, v])) / .03;
        normal[2]! -= (heightAt([u, v + dy]) - heightAt([u, v - dy])) / .03;
      }
      const length = Math.hypot(...normal);
      let along = 0, across = 0;
      if (projection) {
        const du = u - projection.origin[0], dv = v - projection.origin[1];
        along = du * projection.along[0] + dv * projection.along[1];
        across = du * projection.across[0] + dv * projection.across[1];
      }
      // Exact GPU tuple deduplication, not geographic welding or simplification.
      // Keep normals/material boundaries distinct. No new coordinate tolerance.
      for (let axis = 0; axis < 3; axis++) {
        tuple[axis] = pos[axis]!;
        tuple[axis + 3] = normal[axis]! / length;
        tuple[axis + 6] = style.color[axis]!;
      }
      tuple[9] = p[0] / n;
      tuple[10] = 1 - p[1] / n;
      tuple[11] = along;
      tuple[12] = across;
      tuple[13] = roadAppearanceMode(style, !!projection, projection?.radial);
      const key = tupleBits.join(',');
      let index = vertices.get(key);
      if (index === undefined) {
        index = positions.length / 3;
        if (index >= ROAD_SURFACE_LIMITS.maxVertices) throw new Error('ROAD_SURFACE_VERTEX_BUDGET');
        vertices.set(key, index);
        positions.push(tuple[0]!, tuple[1]!, tuple[2]!);
        normals.push(tuple[3]!, tuple[4]!, tuple[5]!);
        colors.push(tuple[6]!, tuple[7]!, tuple[8]!);
        uvs.push(tuple[9]!, tuple[10]!);
        paint.push(tuple[11]!, tuple[12]!, tuple[13]!);
      }
      if(gridKey>=0){
        let byPoint=gridVertices.get(style);
        if(!byPoint)gridVertices.set(style,byPoint=new Map());
        byPoint.set(gridKey,index);
      }
      return index;
    };
    // Consecutive triangles in a clipped polygon share the pivot and
    // previous rim vertex, including all of their projected attributes.
    let pivot: number | undefined, previous: number | undefined;
    for (let i = 1; i + 1 < polygon.length; i++) {
      // CCW east/south parameter space -> reverse for +Up Three normals.
      if (Math.abs(signedArea([polygon[0]!, polygon[i]!, polygon[i + 1]!])) <= 1e-18) {
        previous = undefined;
        continue;
      }
      if (indices.length >= ROAD_SURFACE_LIMITS.maxTriangles * 3) throw new Error('ROAD_SURFACE_TRIANGLE_BUDGET');
      pivot ??= vertex(polygon[0]!);
      const next = vertex(polygon[i + 1]!);
      indices.push(pivot, next, previous ?? vertex(polygon[i]!));
      previous = next;
      if (heightAt) {
        const [a,b,c]=indices.slice(-3).map(id=>id*3);
        const ab=[positions[b!]!-positions[a!]!,positions[b!+1]!-positions[a!+1]!,positions[b!+2]!-positions[a!+2]!];
        const ac=[positions[c!]!-positions[a!]!,positions[c!+1]!-positions[a!+1]!,positions[c!+2]!-positions[a!+2]!];
        // A clipped sliver can collapse when stored in Float32. Omit it
        // from both meshes so the collision index never sees a zero-area face.
        if(Math.hypot(ab[1]!*ac[2]!-ab[2]!*ac[1]!,ab[2]!*ac[0]!-ab[0]!*ac[2]!,ab[0]!*ac[1]!-ab[1]!*ac[0]!)<1e-12)
          indices.length-=3;
        else walkableIndices.push(a!/3,b!/3,c!/3);
      }
    }
  };
  const reserve = (uncovered: ConvexPolygon[], clip: ConvexPolygon,
    onInside?: (polygon: ConvexPolygon) => void): ConvexPolygon[] => {
    const next: ConvexPolygon[] = [];
    for (const piece of uncovered) {
      countOperation();
      const part = partitionConvex(piece, clip);
      if (part.inside.length) onInside?.(part.inside);
      next.push(...part.outside);
      if (next.length > ROAD_SURFACE_LIMITS.maxTrianglePieces) throw new Error('ROAD_SURFACE_COMPLEXITY_BUDGET');
    }
    return next;
  };
  const clipContacts = (faces: ConvexPolygon[], triangle: HeightTriangle,
    contacts: readonly HeightTriangle[]): ConvexPolygon[] => {
    for (const approach of contacts) {
      countOperation();
      const clip = approachContactFootprint(triangle, approach);
      if (clip.length) faces = reserve(faces, clip);
      if (!faces.length) break;
    }
    return faces;
  };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const bin = y * n + x, candidates = bins[bin]!;
    if (!candidates.length && !steelBins[bin]) continue;
    const contacts = approachBins[bin];
    for (let half = 0; half < 2; half++) {
      const triangle: readonly [Point2, Point2, Point2] = half === 0 ? [[x, y], [x + 1, y], [x, y + 1]]
        : [[x + 1, y], [x + 1, y + 1], [x, y + 1]];
      let uncovered: ConvexPolygon[] = [...(dryPanels?.get(bin * 2 + half) ?? [triangle])];
      for (const polygon of reservedBins[bin]??[]) {
        uncovered=reserve(uncovered,polygon);
        if (!uncovered.length) break;
      }
      if (contacts && uncovered.length) {
        const terrainVertex = ([gx, gy]: Point2): HeightTriangle[number] =>
          [gx, gy, t.positions[(gy * (n + 1) + gx) * 3 + 1]!];
        const ground: HeightTriangle = [terrainVertex(triangle[0]), terrainVertex(triangle[1]), terrainVertex(triangle[2])];
        uncovered = clipContacts(uncovered, ground, contacts);
      }
      if (!uncovered.length) continue;
      // Railheads cross asphalt and plazas without replacing the surface or
      // adding a physical ridge. Ballast enters the disjoint arrangement below.
      for (const strip of steelBins[bin] ?? []) for (const piece of uncovered) {
        countOperation();
        const visible = intersectConvex(piece, strip.polygon);
        if (visible.length) emit(visible, x, y, half, strip.style, strip.paintProjection, undefined, .025);
      }
      for (const index of candidates) {
        const primitive = primitives[index]!;
        let interior=index<surveyed.length, outside=false;
        if(interior)for(let k=0;k<primitive.polygon.length;k++){
          const a=primitive.polygon[k]!,b=primitive.polygon[(k+1)%primitive.polygon.length]!;
          const v0=cross2(a,b,triangle[0]),v1=cross2(a,b,triangle[1]),v2=cross2(a,b,triangle[2]);
          if(v0<=0&&v1<=0&&v2<=0){outside=true;break;}
          if(v0<0||v1<0||v2<0)interior=false;
        }
        if(outside)continue;
        const clip = interior ? triangle : intersectConvex(primitive.polygon, triangle);
        if (!clip.length) continue;
        const draw = (polygon: ConvexPolygon): void => {
          const {style, paintProjection, heightAt} = primitive;
          const markings = style.material === 'asphalt' ? crossingBins[bin] : undefined;
          const paint = (visible: ConvexPolygon): void => {
            let remaining = [visible];
            for (const mark of markings ?? []) {
              remaining = reserve(remaining, mark.polygon, marked =>
                emit(marked, x, y, half, {...style, paintMode: 4}, mark.projection, heightAt));
              if (!remaining.length) break;
            }
            for (const piece of remaining) emit(piece, x, y, half, style, paintProjection, heightAt);
          };
          if (!heightAt || !contacts) {
            paint(polygon);
            return;
          }
          // Bevels and sidewalks have their own heights. A bridge can share
          // their top plane even when it is already above the bare terrain.
          const ids = terrainVertices(x, y, half);
          const raised = (p: Point2): HeightTriangle[number] => {
            const weights = terrainWeights(x, y, half, p), uv = mercatorPoint(p);
            const groundY = weights.reduce((sum, weight, i) => sum + weight * t.positions[ids[i]! * 3 + 1]!, 0);
            return [p[0], p[1], groundY + heightAt(uv) * localUp(uv)[1]];
          };
          for (let i = 1; i + 1 < polygon.length; i++) {
            const face = [polygon[0]!, polygon[i]!, polygon[i + 1]!] as const;
            if (signedArea(face) <= 1e-18) continue;
            const lifted: HeightTriangle = [raised(face[0]), raised(face[1]), raised(face[2])];
            for (const visible of clipContacts([face], lifted, contacts))
              paint(visible);
          }
        };
        if(interior){
          for(const piece of uncovered)draw(piece);
          break;
        }
        uncovered = reserve(uncovered, clip, draw);
        if (!uncovered.length) break;
      }
      // Surveyed curbs use a packed median BVH. Each non-root leaf has
      // >=4 faces, so allow 40*2/4+4 bytes per face plus the index buffer.
      // The fixed reserve covers the single-leaf case. Keep legacy margins.
      const walkableBytesPerIndex=surveyed.length ? 10 : 22;
      if(56*vertices.size+2*indices.length+walkableBytesPerIndex*walkableIndices.length+1024>=budget)
        throw new Error('ROAD_SURFACE_BYTES_BUDGET');
    }
  }
  const packet: RoadSurfacePacket = { schema: 'zerana-road-surface-v2', styleVersion: ROAD_STYLE_VERSION,
    cellKey: roadCellKey(t.id), terrainSourceId: t.sourceId, surfaceAuthority: 'visual-on-terrain',
    widthAuthority: surveyed.length ? 'survey-with-fallback' : 'estimated-horizontal-meters', positions: new Float32Array(positions),
    normals: new Float32Array(normals), colors: new Float32Array(colors), uvs: new Float32Array(uvs),
    paintCoordinates: new Float32Array(paint),
    indices: new Uint16Array(indices), walkableIndices: new Uint16Array(walkableIndices),
    triangleCount: indices.length / 3, primitiveCount,
    junctionCount: primitives.filter(p => p.key.startsWith('node/')).length,
    estimatedWidthCount: primitiveCount-surveyed.length, sourceTiles: [...graph.sourceTiles] };
  validateRoadSurface(packet, t);
  return packet;
}
function validBridgeStructures(bridges: NonNullable<RoadSurfacePacket['bridges']>): boolean {
  const structures = bridges.structures;
  if (structures === undefined) return true;
  if (!Array.isArray(structures) || !structures.length || structures.length > bridges.keys.length) return false;
  const keys = new Set(bridges.keys), seen = new Set<string>();
  for (const bridge of structures) {
    if (!bridge || !keys.has(bridge.key) || seen.has(bridge.key) ||
      !['beam', 'arch', 'cable-stayed', 'suspension', 'viaduct', 'lift', 'bascule'].includes(bridge.kind) ||
      !['road', 'pedestrian', 'rail'].includes(bridge.use) ||
      !Number.isFinite(bridge.openFraction) || bridge.openFraction < 0 || bridge.openFraction > 1 ||
      (bridge.openFraction !== 0 && bridge.kind !== 'lift' && bridge.kind !== 'bascule')) return false;
    seen.add(bridge.key);
  }
  return true;
}

export function validateRoadSurface(p: RoadSurfacePacket, t: TerrainCellPacket): void {
  if (!p || p.schema !== 'zerana-road-surface-v2' || p.styleVersion !== ROAD_STYLE_VERSION ||
      p.cellKey !== roadCellKey(t.id) || p.terrainSourceId !== t.sourceId ||
      p.surfaceAuthority !== 'visual-on-terrain' || !['estimated-horizontal-meters','survey-with-fallback'].includes(p.widthAuthority) ||
      ![p.positions, p.normals, p.colors, p.uvs, p.paintCoordinates].every(a => a instanceof Float32Array) ||
      p.positions.length % 3 !== 0 || p.positions.length / 3 > ROAD_SURFACE_LIMITS.maxVertices ||
      p.normals.length !== p.positions.length || p.colors.length !== p.positions.length ||
      p.paintCoordinates.length !== p.positions.length ||
      p.uvs.length * 3 !== p.positions.length * 2 || !(p.indices instanceof Uint16Array) || p.indices.length % 3 !== 0 ||
      p.indices.length > ROAD_SURFACE_LIMITS.maxTriangles * 3 ||
      p.indices.some(i => i >= p.positions.length / 3) || p.triangleCount !== p.indices.length / 3 ||
      !(p.walkableIndices instanceof Uint16Array) || p.walkableIndices.length % 3 !== 0 ||
      p.walkableIndices.length > p.indices.length || p.walkableIndices.some(i => i >= p.positions.length / 3) ||
      (p.buildingShellTriangles!==undefined&&(!Number.isSafeInteger(p.buildingShellTriangles)||
        p.buildingShellTriangles<1||p.buildingShellTriangles*3>p.walkableIndices.length))||
      (p.bridges!==undefined&&(!p.bridges||!Array.isArray(p.bridges.keys)||!p.bridges.keys.length||p.bridges.keys.length>64||
        p.bridges.keys.some(key=>typeof key!=='string'||!key||key.length>256)||
        new Set(p.bridges.keys).size!==p.bridges.keys.length||!Number.isSafeInteger(p.bridges.triangleCount)||
        p.bridges.triangleCount<1||p.bridges.triangleCount>p.triangleCount||!validBridgeStructures(p.bridges)))||
      ![p.primitiveCount,p.junctionCount,p.estimatedWidthCount].every(n => Number.isSafeInteger(n) && n >= 0) ||
      p.primitiveCount > FOOTPRINT_LIMITS.maxPrimitives || p.junctionCount > p.primitiveCount ||
      (p.widthAuthority==='survey-with-fallback' ? p.estimatedWidthCount>=p.primitiveCount : p.estimatedWidthCount!==p.primitiveCount) ||
      p.colors.some(v => v < 0 || v > 1) ||
      !Array.isArray(p.sourceTiles) || p.sourceTiles.length > 16 || p.sourceTiles.some(s => typeof s !== 'string' || s.length > 128) ||
      ![p.positions, p.normals, p.colors, p.uvs, p.paintCoordinates].every(a => a.every(Number.isFinite)) ||
      p.paintCoordinates.some((v, i) => i % 3 === 2 && (!Number.isInteger(v) || v < 0 || v > (p.widthAuthority==='survey-with-fallback' ? ROAD_MATERIAL_MODE.boulevard : ROAD_MATERIAL_MODE.settFrontage))) ||
      p.uvs.some(v => v < -1e-7 || v > 1 + 1e-7) || roadSurfaceBytes(p) > ROAD_SURFACE_LIMITS.maxBytes)
    throw new Error('ROAD_SURFACE_PACKET_CONTRACT');
  // The collider is a subsequence of the visible triangles, never a second mesh.
  let walk = 0;
  for (let i = 0; i < p.indices.length && walk < p.walkableIndices.length; i += 3) {
    if (p.indices[i] === p.walkableIndices[walk] && p.indices[i + 1] === p.walkableIndices[walk + 1] &&
        p.indices[i + 2] === p.walkableIndices[walk + 2]) walk += 3;
  }
  if (walk !== p.walkableIndices.length) throw new Error('ROAD_SURFACE_PACKET_CONTRACT');
}
