import type { Vec3 } from '../geo/linear.js';

// Small, allocation-local Float64 operations. No renderer or global scratch state.
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0]*s, a[1]*s, a[2]*s];
export const dot = (a: Vec3, b: Vec3): number => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
export const length = (v: Vec3): number => Math.hypot(v[0],v[1],v[2]);
export function unit(v: Vec3): Vec3 {
  const n=length(v);
  if (!Number.isFinite(n) || n<1e-12) throw new RangeError('Invalid direction');
  return scale(v,1/n);
}
const clamp = (v: number): number => Math.max(0,Math.min(1,v));
export interface Triangle { readonly a: Vec3; readonly b: Vec3; readonly c: Vec3; }
export interface Box { readonly min: Vec3; readonly max: Vec3; }
export function bounds(points: readonly Vec3[], margin=0): Box {
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
  for(const [x,y,z] of points){
    minX=Math.min(minX,x);minY=Math.min(minY,y);minZ=Math.min(minZ,z);
    maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);maxZ=Math.max(maxZ,z);
  }
  return {min:[minX-margin,minY-margin,minZ-margin],max:[maxX+margin,maxY+margin,maxZ+margin]};
}
export function overlaps(a: Box,b: Box): boolean {
  return a.min[0]<=b.max[0]&&a.max[0]>=b.min[0]&&a.min[1]<=b.max[1]&&a.max[1]>=b.min[1]&&
    a.min[2]<=b.max[2]&&a.max[2]>=b.min[2];
}
function overlapsPacked(box: Box, boxes: Float32Array, offset: number): boolean {
  return !(boxes[offset]!>box.max[0]||boxes[offset+3]!<box.min[0]||
    boxes[offset+1]!>box.max[1]||boxes[offset+4]!<box.min[1]||
    boxes[offset+2]!>box.max[2]||boxes[offset+5]!<box.min[2]);
}
export function closestPoint(p: Vec3,t: Triangle): Vec3 {
  return closestPointWithEdges(p,t,sub(t.b,t.a),sub(t.c,t.a));
}
function closestPointWithEdges(p: Vec3,t: Triangle,ab: Vec3,ac: Vec3): Vec3 {
  const {a,b,c}=t, ap=sub(p,a);
  const d1=dot(ab,ap), d2=dot(ac,ap);
  if(d1<=0 && d2<=0) return a;
  const bp=sub(p,b),d3=dot(ab,bp),d4=dot(ac,bp);
  if(d3>=0 && d4<=d3) return b;
  const vc=d1*d4-d3*d2;
  if(vc<=0 && d1>=0 && d3<=0) return add(a,scale(ab,d1/(d1-d3)));
  const cp=sub(p,c),d5=dot(ab,cp),d6=dot(ac,cp);
  if(d6>=0 && d5<=d6) return c;
  const vb=d5*d2-d1*d6;
  if(vb<=0 && d2>=0 && d6<=0) return add(a,scale(ac,d2/(d2-d6)));
  const va=d3*d6-d5*d4;
  if(va<=0 && d4-d3>=0 && d5-d6>=0) return add(b,scale(sub(c,b),(d4-d3)/(d4-d3+d5-d6)));
  const inv=1/(va+vb+vc);
  return add(a,add(scale(ab,vb*inv),scale(ac,vc*inv)));
}
function segmentPairDifference(segment: ReturnType<typeof prepareContactSegment>,a: Vec3,d2: Vec3,ee: number): Vec3 {
  const {p,axis:d1,axisSquared:aa}=segment;
  const r=sub(p,a),f=dot(d2,r);
  let s=0,t=0;
  if(aa<=1e-24 && ee<=1e-24) return r;
  if(aa<=1e-24) t=clamp(f/ee);
  else {
    const c=dot(d1,r);
    if(ee<=1e-24) s=clamp(-c/aa);
    else {
      const bb=dot(d1,d2),denom=aa*ee-bb*bb;
      s=denom>1e-14*aa*ee ? clamp((bb*f-c*ee)/denom) : 0;
      t=(bb*s+f)/ee;
      if(t<0){t=0;s=clamp(-c/aa);} else if(t>1){t=1;s=clamp((bb-c)/aa);}
    }
  }
  return sub(add(p,scale(d1,s)),add(a,scale(d2,t)));
}
/** Double-sided Möller–Trumbore; t is in metres for a unit ray direction. */
export function rayTriangle(origin: Vec3,direction: Vec3,t: Triangle, edgeToleranceMeters=0): number | null {
  const e1=sub(t.b,t.a),e2=sub(t.c,t.a);
  return rayTriangleWithEdges(origin,direction,t,e1,e2,undefined,edgeToleranceMeters);
}
function rayTriangleWithEdges(origin: Vec3,direction: Vec3,t: Triangle,e1: Vec3,e2: Vec3,
  parallelTolerance: number|undefined,edgeToleranceMeters: number,minFacingCosine?: number): number | null {
  return rayFace(origin,direction,t.a[0],t.a[1],t.a[2],e1[0],e1[1],e1[2],e2[0],e2[1],e2[2],parallelTolerance,edgeToleranceMeters,minFacingCosine);
}
function rayFace(origin: Vec3,direction: Vec3,x: number,y: number,z: number,
  ax: number,ay: number,az: number,bx: number,by: number,bz: number,
  parallelTolerance: number|undefined,edgeToleranceMeters: number,minFacingCosine?: number): number|null {
  const [dx,dy,dz]=direction;
  const hx=dy*bz-dz*by,hy=dz*bx-dx*bz,hz=dx*by-dy*bx;
  const det=ax*hx+ay*hy+az*hz;
  const ab=ax*ax+ay*ay+az*az,ac=bx*bx+by*by+bz*bz;
  if(Math.abs(det)<(parallelTolerance??1e-12*Math.sqrt(ab*ac))) return null;
  if(minFacingCosine!==undefined&&det<minFacingCosine*Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx))
    return null;
  const sx=origin[0]-x,sy=origin[1]-y,sz=origin[2]-z;
  const u=(sx*hx+sy*hy+sz*hz)/det;
  if(u < -1e-12 && edgeToleranceMeters===0) return null;
  const qx=sy*az-sz*ay,qy=sz*ax-sx*az,qz=sx*ay-sy*ax;
  const v=(dx*qx+dy*qy+dz*qz)/det,w=1-u-v;
  if(u < -1e-12 || v < -1e-12 || w < -1e-12){
    if(edgeToleranceMeters===0) return null;
    // Exact interior hits never need the metric padding around a triangle edge.
    const area=Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx);
    if(u < -1e-12 && u < -(1e-12+edgeToleranceMeters*Math.sqrt(ac)/area)) return null;
    if(v < -1e-12 && v < -(1e-12+edgeToleranceMeters*Math.sqrt(ab)/area)) return null;
    if(w < -1e-12 && w < -(1e-12+edgeToleranceMeters*Math.hypot(bx-ax,by-ay,bz-az)/area)) return null;
  }
  const distance=(bx*qx+by*qy+bz*qz)/det;
  return distance>=-1e-9 ? Math.max(0,distance) : null;
}

/** Closest segment/triangle pair, including a segment crossing the triangle face. */
export function segmentTriangle(p: Vec3,q: Vec3,t: Triangle): {distance: number; normal: Vec3} {
  return contactSegmentTriangle(prepareContactSegment(p,q),prepareContactTriangle(t));
}

export function prepareContactSegment(p: Vec3,q: Vec3) {
  const axis=sub(q,p),axisLength=length(axis);
  return {p,q,axis,axisLength,axisSquared:dot(axis,axis),
    direction:axisLength>1e-12 ? scale(axis,1/axisLength) : null};
}

export function prepareContactTriangle(t: Triangle) {
  const ab=sub(t.b,t.a),ac=sub(t.c,t.a),bc=sub(t.c,t.b),ca=sub(t.a,t.c);
  return {t,ab,ac,bc,ca,abSquared:dot(ab,ab),bcSquared:dot(bc,bc),caSquared:dot(ca,ca),
    face:unit(cross(ab,ac)),parallelTolerance:1e-12*length(ab)*length(ac)};
}

export function contactSegmentTriangle(segment: ReturnType<typeof prepareContactSegment>,
  triangle: ReturnType<typeof prepareContactTriangle>): {distance: number; normal: Vec3} {
  const {p,q,axisLength,direction}=segment;
  const {t,ab,ac,bc,ca,face,parallelTolerance}=triangle;
  const faceNormal=()=>scale(face,dot(sub(scale(add(p,q),.5),t.a),face)<0 ? -1 : 1);
  if(direction){
    const hit=rayTriangleWithEdges(p,direction,t,ab,ac,parallelTolerance,0);
    if(hit!==null && hit<=axisLength)return {distance:0,normal:faceNormal()};
  }

  let difference: Vec3 | null=null;
  let best=Infinity;
  const choose=(d: Vec3): void=>{
    const n=length(d);
    if(n<best){best=n;difference=d;}
  };
  choose(sub(p,closestPointWithEdges(p,t,ab,ac)));
  choose(sub(q,closestPointWithEdges(q,t,ab,ac)));
  choose(segmentPairDifference(segment,t.a,ab,triangle.abSquared));
  choose(segmentPairDifference(segment,t.b,bc,triangle.bcSquared));
  choose(segmentPairDifference(segment,t.c,ca,triangle.caSquared));
  return {distance:best,normal:difference===null ? [0,1,0] : best>1e-12 ? scale(difference,1/best) : faceNormal()};
}

type TriangleElements=Uint16Array|Uint32Array;
type PackedTree = Pick<PreparedTriangleIndex,'boxes'|'links'|'sourceIds'>;
type ColliderData=PackedTree & {positions:Float32Array; indices:TriangleElements};
const readVertex=(positions:Float32Array,i:number):Vec3=>[positions[i*3]!,positions[i*3+1]!,positions[i*3+2]!];
const readTriangle=(positions:Float32Array,indices:TriangleElements,offset:number):Triangle=>
  ({a:readVertex(positions,indices[offset]!),b:readVertex(positions,indices[offset+1]!),c:readVertex(positions,indices[offset+2]!)});
function collisionSignature(){
  let low=2166136261,high=0x9e3779b9;
  const addBits=(word:number):void=>{
    low=Math.imul(low^word,16777619);
    high=Math.imul(high^word,0x85ebca6b);
    high^=high>>>16;
  };
  return {
    addIndexed(words:Uint32Array,a:number,b:number,c:number){
      for(let axis=0;axis<3;axis++)addBits(words[a+axis]!);
      for(let axis=0;axis<3;axis++)addBits(words[b+axis]!);
      for(let axis=0;axis<3;axis++)addBits(words[c+axis]!);
    },
    value:()=>`${low>>>0}/${high>>>0}`,
  };
}

function validFace(positions:Float32Array,a:number,b:number,c:number): boolean {
  const abx=positions[b]!-positions[a]!,aby=positions[b+1]!-positions[a+1]!,abz=positions[b+2]!-positions[a+2]!;
  const acx=positions[c]!-positions[a]!,acy=positions[c+1]!-positions[a+1]!,acz=positions[c+2]!-positions[a+2]!;
  return Math.hypot(aby*acz-abz*acy,abz*acx-abx*acz,abx*acy-aby*acx)>=1e-12;
}

// Allocate the exact number of nodes for a median split with at most eight faces per leaf.
function nodeCount(count: number): number {
  const half=count>>1;
  return count<=8 ? 1 : 1+nodeCount(half)+nodeCount(count-half);
}

// A stable split keeps rays that meet exactly on a shared edge deterministic.
// Use one scratch buffer across all levels instead of copying each subtree.
function sortFaces(ids: Uint32Array, scratch: Uint32Array, key: Float64Array, start: number, end: number): void {
  if(end-start<=16){
    for(let i=start+1;i<end;i++){
      const id=ids[i]!, value=key[id]!;
      let j=i;
      while(j>start && key[ids[j-1]!]!>value){ids[j]=ids[j-1]!;j--;}
      ids[j]=id;
    }
    return;
  }
  const mid=(start+end)>>1;
  sortFaces(ids,scratch,key,start,mid);
  sortFaces(ids,scratch,key,mid,end);
  if(key[ids[mid-1]!]!<=key[ids[mid]!]!)return;
  for(let i=start;i<mid;i++)scratch[i]=ids[i]!;
  let left=start,right=mid;
  for(let i=start;left<mid;i++){
    ids[i]=right===end || key[scratch[left]!]!<=key[ids[right]!]! ? scratch[left++]! : ids[right++]!;
  }
}

function buildTree(positions:Float32Array,indices:TriangleElements): PackedTree {
  if(positions.length%3 || indices.length%3 || !indices.length) throw new RangeError('Invalid collider buffers');
  const n=indices.length/3;
  if(n>131072) throw new RangeError('Collider triangle budget exceeded');
  for(let i=0;i<positions.length;i++) if(!Number.isFinite(positions[i]!)) throw new RangeError('Non-finite collider position');
  const nodes=nodeCount(n);
  const boxes=new Float32Array(nodes*6), links=new Int32Array(nodes*4), sourceIds=new Uint32Array(n);
  // Compare sums in Float64, even though bounds and vertices are Float32.
  // Rounding these sums would reorder near-coincident faces at seams.
  const sums=new Float64Array(n*3);
  const centroids=[sums.subarray(0,n),sums.subarray(n,2*n),sums.subarray(2*n)];
  const limits=new Float32Array(6*n), scratch=new Uint32Array(n);
  for(let i=0;i<n;i++){
    const a=indices[3*i]!*3,b=indices[3*i+1]!*3,c=indices[3*i+2]!*3;
    if(Math.max(a,b,c)>=positions.length)throw new RangeError('Collider index out of range');
    if(!validFace(positions,a,b,c))throw new RangeError('Invalid direction');
    sourceIds[i]=i;
    for(let axis=0;axis<3;axis++){
      const u=positions[a+axis]!,v=positions[b+axis]!,w=positions[c+axis]!;
      centroids[axis]![i]=u+v+w;
      limits[i*6+axis]=Math.min(u,v,w);
      limits[i*6+axis+3]=Math.max(u,v,w);
    }
  }
  let next=0;
  function build(start:number,end:number,sortedAxis:number): number {
    const node=next++, b=node*6, o=node*4;
    let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
    for(let i=start;i<end;i++){
      const at=sourceIds[i]!*6;
      minX=Math.min(minX,limits[at]!); minY=Math.min(minY,limits[at+1]!); minZ=Math.min(minZ,limits[at+2]!);
      maxX=Math.max(maxX,limits[at+3]!); maxY=Math.max(maxY,limits[at+4]!); maxZ=Math.max(maxZ,limits[at+5]!);
    }
    boxes[b]=minX; boxes[b+1]=minY; boxes[b+2]=minZ;
    boxes[b+3]=maxX; boxes[b+4]=maxY; boxes[b+5]=maxZ;
    if(end-start<=8){
      links[o]=links[o+1]=-1;
      links[o+2]=start;links[o+3]=end-start;
    }else{
      const dx=maxX-minX,dy=maxY-minY,dz=maxZ-minZ;
      const axis=dz>Math.max(dx,dy) ? 2 : dy>dx ? 1 : 0;
      if(axis!==sortedAxis)sortFaces(sourceIds,scratch,centroids[axis]!,start,end);
      const mid=(start+end)>>1;
      links[o]=build(start,mid,axis);
      links[o+1]=build(mid,end,axis);
    }
    return node;
  }
  build(0,n,-1);
  return {boxes,links,sourceIds};
}

function transferable(tree:PackedTree,positions:Float32Array,indices:TriangleElements): PreparedTriangleIndex {
  const signature=collisionSignature();
  const words=new Uint32Array(positions.buffer,positions.byteOffset,positions.length);
  for(let i=0;i<tree.sourceIds.length;i++){
    const offset=tree.sourceIds[i]!*3;
    signature.addIndexed(words,indices[offset]!*3,indices[offset+1]!*3,indices[offset+2]!*3);
  }
  return {version:'cell-bvh-v2',...tree,signature:signature.value()};
}

/** Immutable cell-local BVH. Render-origin changes never modify these vertices. */
export class TriangleIndex {
  private readonly prepared: ColliderData;
  private readonly adopted: boolean = false;
  readonly triangleCount: number;
  constructor(positions: Float32Array,indices: TriangleElements){
    const tree=buildTree(positions,indices);
    this.prepared={...tree,positions:positions.slice(),indices:indices.slice()};
    this.triangleCount=tree.sourceIds.length;
  }
  /** Workers transfer the tree directly, without copying render buffers or constructing a runtime index. */
  static prepare(positions: Float32Array,indices: TriangleElements): PreparedTriangleIndex {
    return transferable(buildTree(positions,indices),positions,indices);
  }
  snapshot(): PreparedTriangleIndex {
    if(this.adopted)throw new Error('An adopted collider is owned by the physics world');
    const {boxes,links,sourceIds,positions,indices}=this.prepared;
    return transferable({boxes:boxes.slice(),links:links.slice(),sourceIds:sourceIds.slice()},positions,indices);
  }
  /** Validation is cooperative (one batch per next()). The caller transfers
   * ownership of snapshot arrays after success; never mutate or retransfer them.
   * The receiver copies each render buffer once to keep collision immutable. */
  static *adopt(snapshot: PreparedTriangleIndex|LegacyPreparedTriangleIndex, sourcePositions: Float32Array,
    sourceIndices: TriangleElements): Generator<void, TriangleIndex, undefined> {
    const invalid = (): never => { throw new Error('INVALID_PREPARED_COLLIDER'); };
    const n = sourceIndices.length / 3;
    if (!(sourcePositions instanceof Float32Array) || !(sourceIndices instanceof Uint16Array || sourceIndices instanceof Uint32Array) ||
      !Number.isInteger(n) || n < 1 || n > 131072 || sourcePositions.length % 3 || !snapshot ||
      !['cell-bvh-v1','cell-bvh-v2'].includes(snapshot.version) || !(snapshot.boxes instanceof Float32Array) ||
      !(snapshot.links instanceof Int32Array) ||
      !(snapshot.sourceIds instanceof Uint32Array)) invalid();
    const nodes = snapshot.boxes.length / 6, { boxes, links, sourceIds } = snapshot;
    if (!Number.isInteger(nodes) || nodes < 1 || nodes > 2 * n - 1 || links.length !== 4 * nodes ||
      sourceIds.length !== n) invalid();
    if(snapshot.version==='cell-bvh-v1'&&(!(snapshot.triangles instanceof Float32Array)||snapshot.triangles.length!==n*9))invalid();
    const positions=sourcePositions.slice(),indices=sourceIndices.slice();
    for (let i = 0; i < positions.length; i++) {
      if (!Number.isFinite(positions[i]!)) invalid();
      if (i % 384 === 383) yield;
    }
    const idsSeen = new Uint8Array(n), rangesSeen = new Uint8Array(n), parents = new Uint8Array(nodes);
    const signature=snapshot.version==='cell-bvh-v2'?collisionSignature():null;
    const words=new Uint32Array(positions.buffer,positions.byteOffset,positions.length);
    for (let t = 0; t < n; t++) {
      const id = sourceIds[t]!;
      if (id >= n || idsSeen[id]) invalid(); idsSeen[id] = 1;
      const offset=id*3;
      const a=indices[offset]!*3,b=indices[offset+1]!*3,c=indices[offset+2]!*3;
      if(Math.max(a,b,c)>=positions.length)invalid();
      if(snapshot.version==='cell-bvh-v1'){
        const start=t*9;
        for(let axis=0;axis<3;axis++){
          if(snapshot.triangles[start+axis]!==positions[a+axis] ||
            snapshot.triangles[start+3+axis]!==positions[b+axis] ||
            snapshot.triangles[start+6+axis]!==positions[c+axis])invalid();
        }
      }else signature!.addIndexed(words,a,b,c);
      if(!validFace(positions,a,b,c))invalid();
      if (t % 128 === 127) yield;
    }
    if(snapshot.version==='cell-bvh-v2'&&signature!.value()!==snapshot.signature)invalid();
    for (let i = 0; i < nodes; i++) {
      const b = i * 6, o = i * 4, left = links[o]!, right = links[o+1]!, start = links[o+2]!, count = links[o+3]!;
      for (let j = 0; j < 3; j++) if (!Number.isFinite(boxes[b+j]!) || !Number.isFinite(boxes[b+j+3]!) || boxes[b+j]! > boxes[b+j+3]!) invalid();
      if (left === -1 && right === -1) {
        if (start < 0 || count < 1 || count > 8 || start + count > n) invalid();
        for (let t = start; t < start + count; t++) {
          if (rangesSeen[t]) invalid(); rangesSeen[t] = 1;
          const offset=sourceIds[t]!*3;
          for(let j=0;j<3;j++)for(let axis=0;axis<3;axis++){
            const v=positions[indices[offset+j]!*3+axis]!;
            if(v<boxes[b+axis]!||v>boxes[b+axis+3]!)invalid();
          }
        }
      } else {
        if (left <= i || right <= i || left >= nodes || right >= nodes || left === right || count !== 0 || start !== 0) invalid();
        for (const child of [left, right]) {
          if (parents[child]) invalid(); parents[child] = 1;
          for (let j = 0; j < 3; j++) if (boxes[child*6+j]! < boxes[b+j]! || boxes[child*6+j+3]! > boxes[b+j+3]!) invalid();
        }
      }
      if (i % 128 === 127) yield;
    }
    if (parents[0] || parents.subarray(1).some(v => v !== 1) || rangesSeen.some(v => v !== 1)) invalid();
    const index = Object.create(TriangleIndex.prototype) as TriangleIndex;
    const prepared={boxes,links,sourceIds,positions,indices};
    Object.defineProperties(index,{adopted:{value:true},prepared:{value:prepared},triangleCount:{value:n}});
    return index;
  }
  /** A bound around the local origin, including geometry outside its owner cell. */
  get radiusFromOrigin(): number {
    const b=this.prepared.boxes;
    return Math.hypot(Math.max(-b[0]!,b[3]!),Math.max(-b[1]!,b[4]!),Math.max(-b[2]!,b[5]!));
  }
  intersectsBox(box: Box): boolean {
    return overlapsPacked(box,this.prepared.boxes,0);
  }
  /** Ray traversal visits the near end first and tightens the search box after every closer hit. */
  raycast(origin: Vec3, direction: Vec3, maxDistance: number, edgeToleranceMeters = 0, minFacingCosine?: number):
    {distance: number; triangle: Triangle} | null {
    // Order nodes along the ray's dominant axis. The other coordinates are
    // rejected by the bounds of the ray segment, including the edge tolerance.
    let axis=0;
    if(Math.abs(direction[1])>Math.abs(direction[axis]!))axis=1;
    if(Math.abs(direction[2])>Math.abs(direction[axis]!))axis=2;
    const sign=direction[axis]!>0?1:-1;
    const extreme=sign>0?0:3;
    const padding=edgeToleranceMeters+1e-9;
    let box=bounds([origin,add(origin,scale(direction,maxDistance))],padding);
    let nearest=maxDistance, hit: Triangle|null=null, lastOrder=-1;
    const accept=(distance: number,order: number): void=>{
      if(distance<nearest)box=bounds([origin,add(origin,scale(direction,distance))],padding);
      nearest=distance;lastOrder=order;
    };
    const {boxes,links,sourceIds,positions,indices}=this.prepared,stack=[0];
    while(stack.length){
      const id=stack.pop()!;
      if(!overlapsPacked(box,boxes,id*6))continue;
      const o=id*4,left=links[o]!,right=links[o+1]!;
      if(left===-1){
        for(let t=links[o+2]!,end=t+links[o+3]!;t<end;t++){
          const offset=sourceIds[t]!*3;
          const a=indices[offset]!*3,b=indices[offset+1]!*3,c=indices[offset+2]!*3;
          const x=positions[a]!,y=positions[a+1]!,z=positions[a+2]!;
          const distance=rayFace(origin,direction,x,y,z,
            positions[b]!-x,positions[b+1]!-y,positions[b+2]!-z,
            positions[c]!-x,positions[c+1]!-y,positions[c+2]!-z,undefined,edgeToleranceMeters,minFacingCosine);
          if(distance!==null&&(distance<nearest||distance===nearest&&t>lastOrder))accept(distance,t);
        }
      }else if(sign*(boxes[left*6+extreme+axis]!-boxes[right*6+extreme+axis]!)<=0)stack.push(right,left);
      else stack.push(left,right);
    }
    if(lastOrder>=0)hit=readTriangle(positions,indices,sourceIds[lastOrder]!*3);
    return hit?{distance:nearest,triangle:hit}:null;
  }
  query(box: Box): readonly Triangle[]{
    const {boxes,links,sourceIds,positions,indices}=this.prepared, stack = [0], found: Triangle[] = [];
    while (stack.length) {
      const id = stack.pop()!, b = id*6, o = id*4;
      if (!overlapsPacked(box,boxes,b)) continue;
      if (links[o] !== -1) { stack.push(links[o+1]!, links[o]!); continue; }
      for (let t = links[o+2]!; t < links[o+2]! + links[o+3]!; t++) {
        found.push(readTriangle(positions,indices,sourceIds[t]!*3));
      }
    }
    return found;
  }
}

/** Arrays are transferred, not structured-cloned object trees. */
export interface PreparedTriangleIndex {
  readonly version: 'cell-bvh-v2';
  readonly boxes: Float32Array;
  readonly links: Int32Array;
  readonly sourceIds: Uint32Array;
  readonly signature:string;
}
interface LegacyPreparedTriangleIndex extends Omit<PreparedTriangleIndex,'version'|'signature'> {
  readonly version:'cell-bvh-v1';
  readonly triangles:Float32Array;
}
export const colliderArrays=(snapshot:PreparedTriangleIndex|LegacyPreparedTriangleIndex)=>
  [snapshot.boxes,snapshot.links,...(snapshot.version==='cell-bvh-v1'?[snapshot.triangles]:[]),snapshot.sourceIds];
