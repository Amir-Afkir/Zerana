import type { WorldCellId } from '../geo/cell-scheme.js';
import type { GeoAnchor } from '../geo/enu.js';
import { createGeoAnchor } from '../geo/enu.js';
import type { TerrainCellPacket } from '../generation/terrain/terrain-builder.js';
import { BUILDING_LIMITS } from '../generation/buildings/model.js';
import { MAX_STREET_PROP_TRIANGLES } from './building-walls.js';
import { PARKED_VEHICLES } from './parking-vehicles.js';
import { frameTransform, transformPoint, transformDirection } from '../geo/floating-origin.js';
import type { LocalFrameTransform } from '../geo/floating-origin.js';
import { vector } from '../geo/linear.js';
import type { Vec3 } from '../geo/linear.js';
import { add, sub, scale, dot, cross, length, unit, bounds, contactSegmentTriangle, prepareContactSegment,
  prepareContactTriangle, TriangleIndex } from './geometry.js';
import type { Box, Triangle } from './geometry.js';

export const COLLISION = Object.freeze({skinMeters:.015, toleranceMeters:1e-6, maxSweepIterations:32,
  maxSlides:5, maxTriangles:131072, maxQueryTriangles:4096, maxMotionMeters:100,
  maxStreamCellTriangles:Math.floor(22000/3),
  maxBuildingWallTrianglesPerCell:4*BUILDING_LIMITS.maxCellPoints+
    // A porch can add two posts of four faces per building.
    (48+(4+4*BUILDING_LIMITS.maxEntryRisers)*BUILDING_LIMITS.maxPublicPortalsPerBuilding+16+
      BUILDING_LIMITS.maxGardenWallTrianglesPerBuilding)*BUILDING_LIMITS.maxBuildingsPerCell+
    BUILDING_LIMITS.maxStairCollisionTrianglesPerCell+MAX_STREET_PROP_TRIANGLES,
  maxBuildingFloorTrianglesPerCell:2*BUILDING_LIMITS.maxCellPoints+4*BUILDING_LIMITS.maxPublicPortalsPerBuilding*
    BUILDING_LIMITS.maxBuildingsPerCell+BUILDING_LIMITS.maxStairCollisionTrianglesPerCell,
  maxBuildingTreadTrianglesPerCell:2*BUILDING_LIMITS.maxEntryRisers*BUILDING_LIMITS.maxPublicPortalsPerBuilding*
    BUILDING_LIMITS.maxBuildingsPerCell+4*BUILDING_LIMITS.maxStairCollisionTrianglesPerCell,
  maxBuildingDoorTrianglesPerCell:2*BUILDING_LIMITS.maxPublicPortalsPerBuilding*BUILDING_LIMITS.maxBuildingsPerCell, maxWalkableTrianglesPerCell:8192});
const RAY_EDGE_TOLERANCE_METERS = 2e-5;
const SUPPORT_RAY_DISTANCE_METERS = 128;
const MAX_TREAD_RAMP_OFFSET = .24;
const MIN_FOOT_SUPPORT_COSINE = Math.cos(Math.PI/4);
export interface Capsule { readonly foot: Vec3; readonly up: Vec3; readonly height: number; readonly radius: number; }
export interface Motion { readonly position: Vec3; readonly normals: readonly Vec3[]; readonly limited: boolean; }
export interface PhysicsWorld {
  move(capsule: Capsule, delta: Vec3): Motion;
  stepSupport?(capsule: Capsule, drop: number, minCosine: number): Motion | null;
  raycast(origin: Vec3, direction: Vec3, maxDistance: number): {distance:number;normal:Vec3}|null;
  hasSupport(foot: Vec3, up: Vec3, radius: number): boolean;
  rebase(anchor: GeoAnchor): void;
  dispose(): void;
}
interface StairFootSupport { readonly treads: TriangleIndex | null; readonly ramps: TriangleIndex | null; }
interface Collider {
  readonly anchor: GeoAnchor; readonly index: TriangleIndex; readonly packet: TerrainCellPacket;
  readonly walkable: TriangleIndex | undefined;
  reach?: number;
  readonly toCell: LocalFrameTransform; readonly fromCell: LocalFrameTransform;
}
const cellKey = ({level,x,y}: WorldCellId): string => `${level}/${x}/${y}`;
function endpoints(c: Capsule): readonly [Vec3,Vec3] {
  vector(...c.foot); vector(...c.up);
  if(!Number.isFinite(c.height)||!Number.isFinite(c.radius)||c.radius<=0||c.height<2*c.radius||c.height>5||Math.abs(length(c.up)-1)>1e-6)
    throw new RangeError('Invalid metric capsule');
  return [add(c.foot,scale(c.up,c.radius)),add(c.foot,scale(c.up,c.height-c.radius))];
}
function boxDistanceSquared(a: Box,b: Box): number {
  const x=Math.max(0,a.min[0]-b.max[0],b.min[0]-a.max[0]);
  const y=Math.max(0,a.min[1]-b.max[1],b.min[1]-a.max[1]);
  const z=Math.max(0,a.min[2]-b.max[2],b.min[2]-a.max[2]);
  return x*x+y*y+z*z;
}
const triangleBox=({a,b,c}: Triangle): Box=>bounds([a,b,c]);
/** Static triangle colliders copied from a committed terrain snapshot.
 * Positions remain cell-local; rebasing replaces query transforms, never the BVHs.
 * This is kinematic capsule/sphere collision, not a general rigid-body simulator.
 */
export class TerrainPhysics implements PhysicsWorld {
  private colliders: readonly Collider[];
  private readonly buildingWalls = new Map<TerrainCellPacket, TriangleIndex>();
  private readonly parkedVehicles = new Map<TerrainCellPacket, TriangleIndex>();
  private readonly interiorProps = new Map<TerrainCellPacket, TriangleIndex>();
  private readonly buildingPortals = new Map<TerrainCellPacket, { floors: TriangleIndex | null; doors: TriangleIndex | null; footSupport?: StairFootSupport }>();
  private landmarks: readonly {index:TriangleIndex; anchor:GeoAnchor; toCell:LocalFrameTransform; fromCell:LocalFrameTransform}[] = [];
  setLandmarks(entries:readonly {anchor:GeoAnchor;index:TriangleIndex}[]):void {
    if (entries.length>8 || entries.some(e=>!(e.index instanceof TriangleIndex) || e.index.triangleCount>1024))
      throw new RangeError('Landmark collision budget exceeded');
    this.landmarks=entries.map(e=>({...e,toCell:frameTransform(this.frame,e.anchor),fromCell:frameTransform(e.anchor,this.frame)}));
  }
  private count = 0;
  private activeKeys: ReadonlySet<string> | null = null;
  private activeColliders: readonly Collider[] | null = null;
  private built = 0;
  private adopted = 0;
  private frame: GeoAnchor;
  private maxCells: number;
  private maxTriangles: number = COLLISION.maxTriangles;
  private readonly allowPreview: boolean;
  readonly altitudeAuthority: 'ellipsoidal'|'preview-only';
  constructor(packets: readonly TerrainCellPacket[],anchor: GeoAnchor,options: {allowPreview?:boolean;maxCells?:number;prepared?:ReadonlyMap<TerrainCellPacket,TriangleIndex>;walkable?:ReadonlyMap<TerrainCellPacket,TriangleIndex>}={}){
    this.maxCells=options.maxCells??9;this.allowPreview=options.allowPreview===true;this.frame=anchor;
    if(!Number.isInteger(this.maxCells)||this.maxCells<1||this.maxCells>64) throw new RangeError('Invalid collider capacity');
    if(!packets.length||packets.length>this.maxCells) throw new RangeError('Terrain collider capacity exceeded');
    this.altitudeAuthority=packets.some(p=>p.altitudeAuthority==='preview-only')?'preview-only':'ellipsoidal';
    if(this.altitudeAuthority==='preview-only' && options.allowPreview!==true)
      throw new Error('PREVIEW_COLLISION_REQUIRES_EXPLICIT_OPT_IN');
    for(const p of packets){
      if(!['ellipsoidal','preview-only'].includes(p.altitudeAuthority) ||
        (p.altitudeAuthority==='ellipsoidal' && p.verticalReference!=='ELLIPSOIDAL_WGS84'))
        throw new Error('INVALID_COLLIDER_AUTHORITY');
    }
    this.count=packets.reduce((n,p)=>n+p.indices.length/3,0);
    if(this.count>COLLISION.maxTriangles) throw new RangeError('Collision budget exceeded; reduce subdivisions');
    this.built=packets.length;this.adopted=packets.filter(p=>options.prepared?.has(p)).length;
    this.colliders=packets.map(p=>{
      const cell=createGeoAnchor(p.anchor.geodetic);
      return {packet:p,anchor:cell,index:(()=>{const index=options.prepared?.get(p)??new TriangleIndex(p.positions,p.indices);
        if(!(index instanceof TriangleIndex)||index.triangleCount!==p.indices.length/3)throw new Error('INVALID_PREPARED_COLLIDER');
        return index;})(),walkable:this.checkedWalkable(options.walkable?.get(p)),toCell:frameTransform(anchor,cell),fromCell:frameTransform(cell,anchor)};
    });
  }
  /** Publish an incremental set atomically; unchanged packets retain their BVHs.
   * New-cell construction remains bounded to one N<=32 cell per browser frame.
   * The caller pins support cells before eviction. */
  syncPackets(packets: readonly TerrainCellPacket[], prepared: ReadonlyMap<TerrainCellPacket, TriangleIndex> = new Map(),
    walkable: ReadonlyMap<TerrainCellPacket, TriangleIndex> = new Map()): void {
    if(!packets.length||packets.length>this.maxCells) throw new RangeError('Terrain collider capacity exceeded');
    const keys=new Set(packets.map(p=>cellKey(p.id)));
    if(keys.size!==packets.length) throw new Error('Duplicate collider cell');
    const count=packets.reduce((n,p)=>n+p.indices.length/3,0);
    if(count>this.maxTriangles) throw new RangeError('Collision budget exceeded');
    if (this.activeKeys && [...this.activeKeys].some(key=>!keys.has(key)))
      throw new Error('ACTIVE_COLLIDER_EVICTION');
    const old=new Map(this.colliders.map(c=>[cellKey(c.packet.id),c]));
    const next=packets.map(p=>{
      if(p.altitudeAuthority!==this.altitudeAuthority ||
        (p.altitudeAuthority==='preview-only'&&!this.allowPreview) ||
        (p.altitudeAuthority==='ellipsoidal'&&p.verticalReference!=='ELLIPSOIDAL_WGS84')) throw new Error('INVALID_COLLIDER_AUTHORITY');
      const previous=old.get(cellKey(p.id));if(previous?.packet===p)return previous;
      const cell=createGeoAnchor(p.anchor.geodetic);
      const index = prepared.get(p) ?? new TriangleIndex(p.positions,p.indices);
      if (!(index instanceof TriangleIndex) || index.triangleCount !== p.indices.length/3) throw new Error('INVALID_PREPARED_COLLIDER');
      return {packet:p,anchor:cell,index,walkable:this.checkedWalkable(walkable.get(p)),
        toCell:frameTransform(this.frame,cell),fromCell:frameTransform(cell,this.frame)};
    });
    // Count only successfully published builds; existing identities are reused.
    const added = next.filter(c => old.get(cellKey(c.packet.id)) !== c);
    this.built += added.length;
    this.adopted += added.filter(c => prepared.has(c.packet)).length;
    if (this.buildingWalls.size || this.buildingPortals.size || this.interiorProps.size || this.parkedVehicles.size) {
      const resident = new Set(packets);
      for (const packet of this.buildingWalls.keys()) if (!resident.has(packet)) this.buildingWalls.delete(packet);
      for (const packet of this.buildingPortals.keys()) if (!resident.has(packet)) this.buildingPortals.delete(packet);
      for (const packet of this.interiorProps.keys()) if (!resident.has(packet)) this.interiorProps.delete(packet);
      for (const packet of this.parkedVehicles.keys()) if (!resident.has(packet)) this.parkedVehicles.delete(packet);
    }
    this.setColliders(next);this.count=count;
  }
  private checkedWalkable(index: TriangleIndex | undefined): TriangleIndex | undefined {
    if(index && (!(index instanceof TriangleIndex) || index.triangleCount>COLLISION.maxWalkableTrianglesPerCell))
      throw new RangeError('Street collision budget exceeded');
    return index;
  }
  /** Roads prepared by the secondary layer share the same terrain ownership. */
  setWalkable(packet: TerrainCellPacket, index: TriangleIndex | undefined): boolean {
    const collider = this.colliders.find(c => c.packet === packet);
    if (!collider) return false;
    const walkable = this.checkedWalkable(index);
    if (collider.walkable !== walkable)
      this.setColliders(this.colliders.map(c => c === collider ? {...c, walkable, reach:0} : c));
    return true;
  }
  /** Decorative structures use the owning terrain cell's frame and visibility.
   * Superseded packets cannot install walls into the same cell key. */
  setBuildingWalls(packet: TerrainCellPacket, index: TriangleIndex | null): boolean {
    const owner=this.colliders.find(c=>c.packet===packet);
    if (!owner) return false;
    owner.reach=0;
    if (index === null) this.buildingWalls.delete(packet);
    else {
      if (!(index instanceof TriangleIndex) || index.triangleCount > COLLISION.maxBuildingWallTrianglesPerCell)
        throw new RangeError('Building wall collision budget exceeded');
      this.buildingWalls.set(packet, index);
    }
    return true;
  }
  setBuildingPortals(packet: TerrainCellPacket, floors: TriangleIndex | null, doors: TriangleIndex | null, footSupport?: StairFootSupport): boolean {
    const owner=this.colliders.find(c=>c.packet===packet);
    if (!owner) return false;
    owner.reach=0;
    if (floors && (!(floors instanceof TriangleIndex) || floors.triangleCount>COLLISION.maxBuildingFloorTrianglesPerCell) ||
        doors && (!(doors instanceof TriangleIndex) || doors.triangleCount>COLLISION.maxBuildingDoorTrianglesPerCell))
      throw new RangeError('Building portal collision budget exceeded');
    if (footSupport&&[footSupport.treads,footSupport.ramps].some(index=>index!==null&&
      (!(index instanceof TriangleIndex)||index.triangleCount>COLLISION.maxBuildingTreadTrianglesPerCell)))
      throw new RangeError('Building stair support budget exceeded');
    if (floors || doors || footSupport?.treads)
      this.buildingPortals.set(packet, { floors, doors, ...(footSupport?.treads ? {footSupport} : {}) });
    else this.buildingPortals.delete(packet);
    return true;
  }
  setParkedVehicles(packet: TerrainCellPacket, index: TriangleIndex | null): void {
    const owner=this.colliders.find(c=>c.packet===packet);
    if (!owner) return;
    owner.reach=0;
    if (index && index.triangleCount > PARKED_VEHICLES.trianglesPerVehicle * 64)
      throw new RangeError('Parked vehicle collision budget exceeded');
    if (index) this.parkedVehicles.set(packet,index);
    else this.parkedVehicles.delete(packet);
  }
  setInteriorProps(packet: TerrainCellPacket, index: TriangleIndex | null): boolean {
    const owner=this.colliders.find(c=>c.packet===packet);
    if (!owner) return false;
    owner.reach=0;
    const {maxBuildingsPerCell,interiorPropsPerBuilding,extraInteriorPropsPerCell}=BUILDING_LIMITS;
    const maxProps=maxBuildingsPerCell*interiorPropsPerBuilding+extraInteriorPropsPerCell;
    if (index && (!(index instanceof TriangleIndex) || index.triangleCount>maxProps*10))
      throw new RangeError('Interior prop collision budget exceeded');
    if (index) this.interiorProps.set(packet,index);
    else this.interiorProps.delete(packet);
    return true;
  }
  /** Visibility and collision activation change together, without rebuilding a BVH. */
  setActiveCells(ids: readonly WorldCellId[] | null): void {
    if (ids === null) { this.activeKeys = null; this.activeColliders = null; return; }
    const keys = new Set(ids.map(cellKey));
    const active=this.colliders.filter(c=>keys.has(cellKey(c.packet.id)));
    const activeKeys=new Set(active.map(c=>cellKey(c.packet.id)));
    if (ids.some(id => id.scheme !== 'web-mercator') || !keys.size || keys.size !== ids.length || activeKeys.size!==keys.size)
      throw new Error('ACTIVE_COLLIDER_NOT_RESIDENT');
    this.activeKeys = keys;
    this.activeColliders = active;
  }
  private setColliders(colliders: readonly Collider[]): void {
    const keys=this.activeKeys;
    this.activeColliders=keys?colliders.filter(c=>keys.has(cellKey(c.packet.id))):null;
    this.colliders=colliders;
  }
  get activeColliderCount(): number { return (this.activeColliders??this.colliders).length; }
  get bvhBuildCount(): number { return this.built; }
  get mainThreadBvhBuildCount(): number { return this.built - this.adopted; }
  get preparedBvhAdoptions(): number { return this.adopted; }
  setCapacity(capacity: number, triangleCapacity: number = COLLISION.maxTriangles): void {
    if(!Number.isInteger(capacity)||capacity<this.colliders.length||capacity<1||capacity>64) throw new RangeError('Invalid collider capacity');
    if(!Number.isInteger(triangleCapacity)||triangleCapacity<this.count||triangleCapacity<1||
      triangleCapacity>Math.max(COLLISION.maxTriangles,capacity*COLLISION.maxStreamCellTriangles)) throw new RangeError('Invalid collision budget');
    this.maxCells=capacity;
    this.maxTriangles=triangleCapacity;
  }
  get triangleCount(): number { return this.count; }
  get streetTriangleCount(): number { return this.colliders.reduce((n,c)=>n+(c.walkable?.triangleCount??0),0); }
  get colliderCount(): number { return this.colliders.length; }
  rebase(anchor: GeoAnchor): void {
    // Prepare every transform before publishing the new frame in one assignment.
    this.setColliders(this.colliders.map(c=>({...c,toCell:frameTransform(anchor,c.anchor),fromCell:frameTransform(c.anchor,anchor)})));
    this.frame=anchor;
    this.setLandmarks(this.landmarks);
  }
  dispose(): void { this.colliders=[];this.activeColliders=null;this.landmarks=[];this.buildingWalls.clear();this.buildingPortals.clear();this.interiorProps.clear();this.parkedVehicles.clear();this.count=0;this.activeKeys=null; }
  // Test in the current render frame before doing per-cell transforms. The
  // sphere encloses every attached mesh, even a bridge crossing the cell edge.
  // Refresh it after attachment changes. Rebasing moves its centre only.
  private near(c: Collider, box: Box): boolean {
    if (!c.reach) {
      const portal=this.buildingPortals.get(c.packet);
      c.reach=Math.max(c.index.radiusFromOrigin,c.walkable?.radiusFromOrigin??0,
        this.buildingWalls.get(c.packet)?.radiusFromOrigin??0,portal?.floors?.radiusFromOrigin??0,
        portal?.doors?.radiusFromOrigin??0,portal?.footSupport?.treads?.radiusFromOrigin??0,
        this.interiorProps.get(c.packet)?.radiusFromOrigin??0,this.parkedVehicles.get(c.packet)?.radiusFromOrigin??0);
    }
    const p=c.fromCell.translationMeters,r=c.reach;
    return p[0]+r>=box.min[0] && p[0]-r<=box.max[0] && p[2]+r>=box.min[2] && p[2]-r<=box.max[2] &&
      p[1]+r>=box.min[1] && p[1]-r<=box.max[1];
  }
  private candidates(points: readonly Vec3[],radius: number): readonly Triangle[]{
    const result: Triangle[]=[];
    // Include the entire swept segment, never just the starting position.
    const path=bounds(points,radius+COLLISION.toleranceMeters);
    for(const c of this.activeColliders??this.colliders){
      if(!this.near(c,path))continue;
      const box=bounds(points.map(p=>transformPoint(p,c.toCell)),radius);
      const portal=this.buildingPortals.get(c.packet);
      for (const index of [c.index,c.walkable,this.buildingWalls.get(c.packet),portal?.floors,portal?.doors,this.interiorProps.get(c.packet),this.parkedVehicles.get(c.packet)]) {
        if (!index) continue;
        const triangles=index.query(box);
        if(result.length+triangles.length>COLLISION.maxQueryTriangles) throw new RangeError('Collision query budget exceeded');
        for(const t of triangles) result.push({a:transformPoint(t.a,c.fromCell),b:transformPoint(t.b,c.fromCell),c:transformPoint(t.c,c.fromCell)});
      }
    }
    for (const site of this.landmarks) {
      const box=bounds(points.map(p=>transformPoint(p,site.toCell)),radius);
      const faces=site.index.query(box);
      if (result.length+faces.length>COLLISION.maxQueryTriangles) throw new RangeError('Collision query budget exceeded');
      for (const t of faces) result.push({a:transformPoint(t.a,site.fromCell),b:transformPoint(t.b,site.fromCell),c:transformPoint(t.c,site.fromCell)});
    }
    return result;
  }
  private sweep(capsule: Capsule,delta: Vec3): {fraction:number;normal:Vec3|null;limited:boolean}{
    const [start,end]=endpoints(capsule),radius=capsule.radius+COLLISION.skinMeters;
    const travel=length(delta);
    const triangles=this.candidates([start,end,add(start,delta),add(end,delta)],radius+COLLISION.toleranceMeters);
    const boxes=triangles.map(triangleBox);
    const prepared: (ReturnType<typeof prepareContactTriangle>|undefined)[]=new Array(triangles.length);
    let fraction=0;
    for(let iteration=0;iteration<COLLISION.maxSweepIterations;iteration++){
      let advance=1-fraction;
      const offset=scale(delta,fraction);
      const segment=prepareContactSegment(add(start,offset),add(end,offset));
      const axisBox=bounds([segment.p,segment.q]);
      for(let i=0;i<triangles.length;i++){
        // The boxes underestimate the gap, and contact cannot close faster
        // than the capsule moves. Such a face cannot shorten this advance.
        const reach=radius+COLLISION.toleranceMeters+travel*advance;
        if(boxDistanceSquared(axisBox,boxes[i]!)>reach*reach) continue;
        const t=prepared[i]??=prepareContactTriangle(triangles[i]!);
        const contact=contactSegmentTriangle(segment,t);
        const closing=-dot(contact.normal,delta);
        // A separating supporting plane cannot be crossed by this straight sweep.
        if(closing<=1e-12) continue;
        const gap=contact.distance-radius;
        if(gap<=COLLISION.toleranceMeters) return {fraction,normal:contact.normal,limited:false};
        advance=Math.min(advance,gap/closing);
      }
      if(advance>=1-fraction) return {fraction:1,normal:null,limited:false};
      // Stay strictly on the conservative side of the supporting plane.
      fraction+=advance*.999;
    }
    return {fraction,normal:null,limited:true}; // Never complete an unproven remainder.
  }
  // During a step, stop the sole at its first contact. The ordinary slide
  // would push it sideways off the rounded edge and back onto the lower road.
  stepSupport(capsule: Capsule,drop:number,minCosine:number): Motion | null {
    if(!(drop>0&&drop<=COLLISION.maxMotionMeters))return null;
    const {up,foot,radius}=capsule,delta=scale(up,-drop);
    const hit=this.sweep(capsule,delta);
    if(!hit.normal||hit.limited)return null;
    const position=add(foot,scale(delta,hit.fraction));
    const cosine=dot(hit.normal,up);
    if(cosine>=minCosine)return {position,normals:[hit.normal],limited:false};
    if(cosine<=0)return null;
    // A steep normal may be the rim of a flat tread. Check the actual
    // surface just beyond the contact, rejecting ramps and high risers.
    const inset=scale(sub(scale(up,cosine),hit.normal),radius+COLLISION.skinMeters+.012);
    const above=add(add(foot,inset),scale(up,.02));
    const tread=this.raycast(above,scale(up,-1),drop+.04);
    if(!tread||tread.distance<.02+COLLISION.skinMeters-1e-5||dot(tread.normal,up)<minCosine)return null;
    const edgeBelow=drop*hit.fraction+.02-radius+(radius+COLLISION.skinMeters)*cosine;
    if(Math.abs(tread.distance-edgeBelow)>.015)return null;
    return {position,normals:[tread.normal],limited:false};
  }
  move(capsule: Capsule,delta: Vec3): Motion {
    endpoints(capsule);vector(...delta);
    if(length(delta)>COLLISION.maxMotionMeters) throw new RangeError('Motion exceeds bounded sweep domain');
    let position=capsule.foot,remaining=delta;
    const normals: Vec3[]=[];
    // Small numerical overlap recovery only. Deeply invalid spawns fail closed.
    for(let i=0;i<8;i++){
      const [a,b]=endpoints({...capsule,foot:position});
      const segment=prepareContactSegment(a,b);
      const axisBox=bounds([a,b]),radius=capsule.radius+COLLISION.skinMeters;
      const reach=radius+COLLISION.toleranceMeters;
      let depth=0,normal: Vec3=[0,1,0];
      for(const t of this.candidates([a,b],radius)){
        if(boxDistanceSquared(axisBox,triangleBox(t))>reach*reach) continue;
        const hit=contactSegmentTriangle(segment,prepareContactTriangle(t));
        const penetration=radius-hit.distance;
        if(penetration>depth){depth=penetration;normal=hit.normal;}
      }
      if(depth<=COLLISION.toleranceMeters) break;
      if(depth>.25 || i===7) return {position:capsule.foot,normals:[],limited:true};
      position=add(position,scale(normal,depth+COLLISION.toleranceMeters));normals.push(normal);
    }
    for(let slide=0;slide<COLLISION.maxSlides;slide++){
      if(length(remaining)<1e-10) return {position,normals,limited:false};
      const hit=this.sweep({...capsule,foot:position},remaining);
      position=add(position,scale(remaining,hit.fraction));
      if(hit.limited) return {position,normals,limited:true};
      if(!hit.normal) return {position,normals,limited:false};
      normals.push(hit.normal);remaining=scale(remaining,1-hit.fraction);
      remaining=sub(remaining,scale(hit.normal,Math.min(0,dot(remaining,hit.normal))));
    }
    return {position,normals,limited:length(remaining)>1e-8};
  }
  raycast(origin: Vec3,direction: Vec3,maxDistance: number): {distance:number;normal:Vec3}|null {
    vector(...origin);direction=unit(direction);
    if(!Number.isFinite(maxDistance)||maxDistance<=0||maxDistance>512) throw new RangeError('Invalid ray length');
    return this.raycastColliders(origin,direction,maxDistance,this.activeColliders??this.colliders);
  }
  /** Visual support for a boot. Treads overlay the capsule's continuous stair ramp. */
  raycastFootSupport(origin: Vec3, up: Vec3, maxDistance: number): {distance:number;normal:Vec3}|null {
    vector(...origin);up=unit(up);
    if(!Number.isFinite(maxDistance)||maxDistance<=0||maxDistance>512) throw new RangeError('Invalid ray length');
    return this.raycastColliders(origin,scale(up,-1),maxDistance,this.activeColliders??this.colliders,up);
  }
  private raycastColliders(origin: Vec3,direction: Vec3,maxDistance: number,colliders: readonly Collider[], supportUp?: Vec3): {distance:number;normal:Vec3}|null {
    let nearest=maxDistance,normal: Vec3|null=null;
    let treadDistance=maxDistance,treadNormal:Vec3|null=null;
    let rampDistance=Infinity;
    const minCosine=supportUp?MIN_FOOT_SUPPORT_COSINE:undefined;
    const path=colliders.length>1 ? bounds([origin,add(origin,scale(direction,maxDistance))],RAY_EDGE_TOLERANCE_METERS*2) : null;
    for(const c of colliders){
      if(path&&!this.near(c,path))continue;
      const from=transformPoint(origin,c.toCell),dir=transformDirection(direction,c.toCell);
      const portal=this.buildingPortals.get(c.packet);
      for(const index of [c.index,c.walkable,portal?.floors]){
        const hit=index?.raycast(from,dir,nearest,RAY_EDGE_TOLERANCE_METERS,minCosine);
        if(!hit)continue;
        const {a,b,c:third}=hit.triangle;
        nearest=hit.distance;
        normal=transformDirection(unit(cross(sub(b,a),sub(third,a))),c.fromCell);
      }
      if(supportUp&&portal?.footSupport?.treads){
        const {treads,ramps}=portal.footSupport;
        const hit=treads.raycast(from,dir,Math.min(treadDistance,nearest+MAX_TREAD_RAMP_OFFSET),RAY_EDGE_TOLERANCE_METERS,minCosine);
        if(hit){
          const {a,b,c:third}=hit.triangle;
          treadNormal=transformDirection(unit(cross(sub(b,a),sub(third,a))),c.fromCell);
          treadDistance=hit.distance;
          rampDistance=ramps?.raycast(from,dir,maxDistance,RAY_EDGE_TOLERANCE_METERS,minCosine)?.distance??Infinity;
        }
      }
    }
    // At a stair nosing the capsule ramp can pass just above either tread.
    // Accept the rendered surface on its own level, even below that ramp.
    const onStairRamp=normal&&supportUp&&dot(normal,supportUp)<.9995&&Math.abs(nearest-rampDistance)<.001;
    if(treadNormal&&(!normal||treadDistance<=nearest||onStairRamp&&treadDistance-nearest<=MAX_TREAD_RAMP_OFFSET))
      return {distance:treadDistance,normal:treadNormal};
    return normal?{distance:nearest,normal}:null;
  }
  hasSupport(foot: Vec3,up: Vec3,radius: number): boolean {
    // Conservative operational guard for the loaded patch. Nine footprint probes;
    // not a proof of arbitrary polygon coverage and not a streaming fallback.
    const right=unit(cross(up,Math.abs(up[0])<.8?[1,0,0]:[0,0,1])),forward=cross(right,up);
    const origin=add(foot,up),down=unit(scale(up,-1)),probeRadius=radius+.05;
    vector(...origin);
    // Enclose all nine parallel probes in each cell's own frame. Consider street
    // geometry independently since bridge decks can extend beyond the terrain.
    const margin=Math.abs(probeRadius)*Math.max(1,length(up))+2*RAY_EDGE_TOLERANCE_METERS;
    const active=this.activeColliders??this.colliders;
    const path=bounds([origin,add(origin,scale(down,SUPPORT_RAY_DISTANCE_METERS))],margin);
    const colliders=Number.isFinite(margin)?active.filter(c=>{
      if(!this.near(c,path))return false;
      const from=transformPoint(origin,c.toCell),dir=transformDirection(down,c.toCell);
      const box=bounds([from,add(from,scale(dir,SUPPORT_RAY_DISTANCE_METERS))],margin);
      return c.index.intersectsBox(box)||c.walkable?.intersectsBox(box)||this.buildingPortals.get(c.packet)?.floors?.intersectsBox(box);
    }):active;
    for(let i=-1;i<8;i++){
      const offset=i<0?[0,0,0] as Vec3:add(scale(right,Math.cos(i*Math.PI/4)*probeRadius),scale(forward,Math.sin(i*Math.PI/4)*probeRadius));
      const from=add(add(foot,offset),up);vector(...from);
      const hit=this.raycastColliders(from,down,SUPPORT_RAY_DISTANCE_METERS,colliders);
      if(!hit || dot(hit.normal,up)<=0) return false;
    }
    return true;
  }
}
