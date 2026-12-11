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
  parallelTolerance: number|undefined,edgeToleranceMeters: number): number | null {
  return rayFace(origin,direction,t.a[0],t.a[1],t.a[2],e1[0],e1[1],e1[2],e2[0],e2[1],e2[2],parallelTolerance,edgeToleranceMeters);
}
function rayFace(origin: Vec3,direction: Vec3,x: number,y: number,z: number,
  ax: number,ay: number,az: number,bx: number,by: number,bz: number,
  parallelTolerance: number|undefined,edgeToleranceMeters: number): number|null {
  const [dx,dy,dz]=direction;
  const hx=dy*bz-dz*by,hy=dz*bx-dx*bz,hz=dx*by-dy*bx;
  const det=ax*hx+ay*hy+az*hz;
  const ab=ax*ax+ay*ay+az*az,ac=bx*bx+by*by+bz*bz;
  if(Math.abs(det)<(parallelTolerance??1e-12*Math.sqrt(ab*ac))) return null;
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

interface IndexedTriangle extends Triangle { readonly sourceIndex: number; }
interface Leaf { readonly box: Box; readonly triangles: readonly IndexedTriangle[]; readonly first: number; }
interface Branch { readonly box: Box; readonly left: Node; readonly right: Node; }
type Node=Leaf|Branch;
type TriangleElements=Uint16Array|Uint32Array;
type AdoptedIndex=Pick<PreparedTriangleIndex,'boxes'|'links'|'sourceIds'> & {positions:Float32Array; indices:TriangleElements};
const readVertex=(positions:Float32Array,i:number):Vec3=>[positions[i*3]!,positions[i*3+1]!,positions[i*3+2]!];
const readTriangle=(positions:Float32Array,indices:TriangleElements,offset:number):Triangle=>
  ({a:readVertex(positions,indices[offset]!),b:readVertex(positions,indices[offset+1]!),c:readVertex(positions,indices[offset+2]!)});
function collisionSignature(){
  const coord=new Float32Array(1),bits=new Uint32Array(coord.buffer);
  let low=2166136261,high=0x9e3779b9;
  const addBits=(word:number):void=>{
    low=Math.imul(low^word,16777619);
    high=Math.imul(high^word,0x85ebca6b);
    high^=high>>>16;
  };
  return {
    add({a,b,c}:Triangle){
      for(const point of [a,b,c])for(const axis of point){
        coord[0]=axis;
        addBits(bits[0]!);
      }
    },
    addIndexed(words:Uint32Array,a:number,b:number,c:number){
      for(let axis=0;axis<3;axis++)addBits(words[a+axis]!);
      for(let axis=0;axis<3;axis++)addBits(words[b+axis]!);
      for(let axis=0;axis<3;axis++)addBits(words[c+axis]!);
    },
    value:()=>`${low>>>0}/${high>>>0}`,
  };
}

/** Immutable cell-local BVH. Render-origin changes never modify these vertices. */
export class TriangleIndex {
  private readonly root: Node | null;
  private readonly prepared: AdoptedIndex | null = null;
  readonly triangleCount: number;
  constructor(positions: Float32Array,indices: Uint16Array|Uint32Array){
    if(positions.length%3 || indices.length%3 || !indices.length) throw new RangeError('Invalid collider buffers');
    if(indices.length/3>131072) throw new RangeError('Collider triangle budget exceeded');
    for(const v of positions) if(!Number.isFinite(v)) throw new RangeError('Non-finite collider position');
    const read=(i: number): Vec3=>{
      if(i*3+2>=positions.length) throw new RangeError('Collider index out of range');
      return readVertex(positions,i);
    };
    const triangles: IndexedTriangle[]=[];
    for(let i=0;i<indices.length;i+=3){
      const t={a:read(indices[i]!),b:read(indices[i+1]!),c:read(indices[i+2]!),sourceIndex:i/3};
      unit(cross(sub(t.b,t.a),sub(t.c,t.a)));triangles.push(t);
    }
    this.triangleCount=triangles.length;
    let order=0;
    const build=(items: IndexedTriangle[]): Node=>{
      // Avoid spreading a potentially large array into Math.min/max.
      const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
      for(const t of items) for(const p of [t.a,t.b,t.c]) for(let i=0;i<3;i++){
        min[i]=Math.min(min[i]!,p[i]!);max[i]=Math.max(max[i]!,p[i]!);
      }
      const box={min:min as unknown as Vec3,max:max as unknown as Vec3};
      if(items.length<=8){
        const first=order;order+=items.length;
        return {box,triangles:items,first};
      }
      let axis=0;for(let i=1;i<3;i++) if(max[i]!-min[i]!>max[axis]!-min[axis]!) axis=i;
      items.sort((a,b)=>(a.a[axis]!+a.b[axis]!+a.c[axis]!)-(b.a[axis]!+b.b[axis]!+b.c[axis]!));
      const middle=Math.floor(items.length/2);
      return {box,left:build(items.slice(0,middle)),right:build(items.slice(middle))};
    };
    this.root=build(triangles);
  }
  /** Transfer the tree and its triangle order. The receiver uses the exact
   * terrain/road position and index buffers already carried by the packet. */
  snapshot(): PreparedTriangleIndex {
    if (this.prepared) throw new Error('An adopted collider is owned by the physics world');
    const boxes: number[] = [], links: number[] = [], sourceIds: number[] = [],signature=collisionSignature();
    const visit = (node: Node): number => {
      const id = boxes.length / 6;
      boxes.push(...node.box.min, ...node.box.max); links.push(-1, -1, 0, 0);
      if ('triangles' in node) {
        links[id * 4 + 2] = sourceIds.length; links[id * 4 + 3] = node.triangles.length;
        for(const triangle of node.triangles){sourceIds.push(triangle.sourceIndex);signature.add(triangle);}
      } else { links[id * 4] = visit(node.left); links[id * 4 + 1] = visit(node.right); }
      return id;
    };
    visit(this.root!);
    return { version: 'cell-bvh-v2', boxes: new Float32Array(boxes), links: new Int32Array(links),
      sourceIds: new Uint32Array(sourceIds),signature:signature.value() };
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
      const abx=positions[b]!-positions[a]!,aby=positions[b+1]!-positions[a+1]!,abz=positions[b+2]!-positions[a+2]!;
      const acx=positions[c]!-positions[a]!,acy=positions[c+1]!-positions[a+1]!,acz=positions[c+2]!-positions[a+2]!;
      if(Math.hypot(aby*acz-abz*acy,abz*acx-abx*acz,abx*acy-aby*acx)<1e-12)invalid();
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
    Object.defineProperties(index,{root:{value:null},prepared:{value:prepared},triangleCount:{value:n}});
    return index;
  }
  intersectsBox(box: Box): boolean {
    return this.prepared ? overlapsPacked(box,this.prepared.boxes,0) : !!this.root && overlaps(box,this.root.box);
  }
  /** Ray traversal visits the near end first and tightens the search box after every closer hit. */
  raycast(origin: Vec3, direction: Vec3, maxDistance: number, edgeToleranceMeters = 0):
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
    if(this.prepared){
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
              positions[c]!-x,positions[c+1]!-y,positions[c+2]!-z,undefined,edgeToleranceMeters);
            if(distance!==null&&(distance<nearest||distance===nearest&&t>lastOrder))accept(distance,t);
          }
        }else if(sign*(boxes[left*6+extreme+axis]!-boxes[right*6+extreme+axis]!)<=0)stack.push(right,left);
        else stack.push(left,right);
      }
      if(lastOrder>=0)hit=readTriangle(positions,indices,sourceIds[lastOrder]!*3);
    }else{
      const visit=(node: Node): void=>{
        if(!overlaps(box,node.box))return;
        if('triangles' in node){
          for(let i=0;i<node.triangles.length;i++){
            const triangle=node.triangles[i]!,order=node.first+i;
            const distance=rayTriangle(origin,direction,triangle,edgeToleranceMeters);
            if(distance!==null&&(distance<nearest||distance===nearest&&order>lastOrder)){
              accept(distance,order);hit=triangle;
            }
          }
        }else{
          const near=sign>0?'min':'max';
          if(sign*(node.left.box[near][axis]!-node.right.box[near][axis]!)<=0){visit(node.left);visit(node.right);}
          else {visit(node.right);visit(node.left);}
        }
      };
      visit(this.root!);
    }
    return hit?{distance:nearest,triangle:hit}:null;
  }
  query(box: Box): readonly Triangle[]{
    if (this.prepared) {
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
    const found: Triangle[]=[];
    const visit=(node: Node): void=>{
      if(!overlaps(box,node.box)) return;
      if('triangles' in node) found.push(...node.triangles);else{visit(node.left);visit(node.right);}
    };
    visit(this.root!);return found;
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
