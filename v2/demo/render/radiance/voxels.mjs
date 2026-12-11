import { BackSide, Box3, Color, DoubleSide, Matrix4, Vector2, Vector3 } from 'three';

export const SIZE=[64,32,64];
export const VOXEL=.6;
const [WIDTH,HEIGHT,DEPTH]=SIZE;
const VOLUME=WIDTH*HEIGHT*DEPTH, EXTENT=SIZE.map(n=>n*VOXEL);
const MAX_INSTANCES=256;
const byte=value=>Math.round(255*Math.max(0,Math.min(1,value)));
const encodeEmission=value=>byte(Math.sqrt(value/16));
const positive=value=>Math.max(0,value);

export function voxelOrigin(eye){
  const align=(x,step)=>Math.round(x/step)*step;
  return new Vector3(align(eye.x,VOXEL*8)-EXTENT[0]/2,
    align(eye.y,VOXEL*4)-VOXEL*8,align(eye.z,VOXEL*8)-EXTENT[2]/2);
}

function opaque(material){
  return material?.visible&&!material.transparent&&!material.wireframe&&material.alphaTest<.08&&
    (material.isMeshStandardMaterial||material.userData.radianceEmission!==undefined);
}

function captureTexture(texture){
  const image=texture.image;
  if(!image?.width||!image.height)return null;
  try{
    if(texture.isDataTexture&&!image.data)return null;
    if(texture.isDataTexture&&image.data instanceof Uint8Array&&image.data.length===image.width*image.height*4)
      return {pixels:image.data,width:image.width,height:image.height};
    if(texture.isDataTexture)return null;
    const canvas=document.createElement('canvas');
    canvas.width=Math.min(128,image.width);canvas.height=Math.min(128,image.height);
    const context=canvas.getContext('2d',{willReadFrequently:true});
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return {pixels:context.getImageData(0,0,canvas.width,canvas.height).data,width:canvas.width,height:canvas.height};
  }catch{return null;}
}

export class VoxelTextureCache {
  constructor(){this.images=new WeakMap();this.uv=new Vector2();}
  get(texture){
    if(!texture)return null;
    const previous=this.images.get(texture);
    if(previous?.version===texture.version)return previous.data;
    const data=captureTexture(texture);
    if(texture.image?.width)this.images.set(texture,{version:texture.version,data});
    return data;
  }
  sample(texture,data,u,v,out){
    out.fill(1);
    if(!data)return;
    const {x,y}=texture.transformUv(this.uv.set(u,v));
    const i=4*(Math.min(data.width-1,Math.floor(x*data.width))+
      data.width*Math.min(data.height-1,Math.floor(y*data.height)));
    for(let k=0;k<3;k++){
      const c=data.pixels[i+k]/255;
      out[k]=texture.colorSpace==='srgb'?(c<=.04045?c/12.92:((c+.055)/1.055)**2.4):c;
    }
  }
}

/** Snapshot only meshes intersecting the current local volume. Instances and
 * the floating world origin are resolved before the incremental raster pass. */
export function captureVoxelScene(scene,origin){
  const volume=new Box3(origin,origin.clone().add(new Vector3(...EXTENT)));
  const bounds=new Box3(),matrix=new Matrix4(),tint=new Color(),entries=[];
  const visit=object=>{
    if(!object.visible||object.userData.radiance===false||
        ['relief-horizon','scenery-horizon','district-sky'].includes(object.name))return;
    if(object.isMesh&&!object.isSkinnedMesh){
      const {geometry,material}=object, materials=Array.isArray(material)?material:[material];
      if(geometry.attributes.position&&materials.some(opaque)){
        for(const m of materials)for(const map of [m?.map,m?.emissiveMap])if(map?.matrixAutoUpdate)map.updateMatrix();
        if(!geometry.boundingBox)geometry.computeBoundingBox();
        const count=object.isInstancedMesh?Math.min(object.count,MAX_INSTANCES):1;
        for(let i=0;i<count;i++){
          if(object.isInstancedMesh){
            object.getMatrixAt(i,matrix);
            matrix.premultiply(object.matrixWorld);
          }else matrix.copy(object.matrixWorld);
          if(!bounds.copy(geometry.boundingBox).applyMatrix4(matrix).intersectsBox(volume))continue;
          tint.setRGB(1,1,1);
          if(object.isInstancedMesh&&object.instanceColor)object.getColorAt(i,tint);
          const elements=matrix.elements;
          const id=[geometry.uuid,geometry.attributes.position.version,geometry.index?.version,tint.getHex(),
            ...materials.map(m=>m?[m.uuid,m.color?.getHex(),m.emissive?.getHex(),m.emissiveIntensity,
              m.emissiveMap?.version,m.map?.version,m.metalness,m.roughness,m.version,m.userData.radianceEmission,
              m.map?.matrix.elements,m.emissiveMap?.matrix.elements].join(':'):''),
            ...elements.map((n,j)=>Math.round(n*(j>=12?20:128)))].join('/');
          entries.push({geometry,materials,matrix:matrix.clone(),tint:tint.clone(),id});
        }
      }
    }
    for(const child of object.children)visit(child);
  };
  visit(scene);
  return {entries,signature:entries.map(entry=>entry.id).join('|')};
}

function projectVertex(matrix,positions,i,origin,out){
  const [a,b,c,,d,e,f,,g,h,j,,tx,ty,tz]=matrix.elements;
  const x=positions.getX(i), y=positions.getY(i), z=positions.getZ(i);
  out[0]=(a*x+d*y+g*z+tx-origin.x)/VOXEL;
  out[1]=(b*x+e*y+h*z+ty-origin.y)/VOXEL;
  out[2]=(c*x+f*y+j*z+tz-origin.z)/VOXEL;
}

function* triangles(entries){
  for(const entry of entries){
    const {geometry,materials}=entry;
    const total=geometry.index?.count??geometry.attributes.position.count;
    const first=geometry.drawRange.start, end=Math.min(total,first+geometry.drawRange.count);
    const groups=materials.length>1?geometry.groups:[{start:first,count:end-first,materialIndex:0}];
    for(const group of groups){
      const material=materials[group.materialIndex];
      if(!opaque(material))continue;
      for(let i=Math.max(first,group.start),stop=Math.min(end,group.start+group.count);i+2<stop;i+=3)
        yield {entry,material,i};
    }
  }
}

/** Conservative dominant-axis surface voxelization. Emitters take precedence
 * if an emitter and an opaque face share a voxel. Empty space retains zero. */
export class VoxelBuild {
  constructor(snapshot,origin,textureCache){
    this.origin=origin;
    this.signature=snapshot.signature;
    this.triangles=triangles(snapshot.entries);
    this.albedo=new Uint8Array(VOLUME*4);
    this.normal=new Uint8Array(VOLUME*4);
    this.emission=new Uint8Array(VOLUME*4);
    this.textureCache=textureCache;
    this.points=[[0,0,0],[0,0,0],[0,0,0]];
    this.diffuseSample=[1,1,1];
    this.emissionSample=[1,1,1];
    this.count=0;this.occupied=0;this.emitters=0;
  }
  step(deadline){
    do{
      for(let batch=0;batch<24;batch++){
        const next=this.triangles.next();
        if(next.done)return true;
        this.rasterize(next.value);
        this.count++;
      }
    }while(performance.now()<deadline);
    return false;
  }
  rasterize({entry:{geometry,matrix,tint},material,i}){
    const {position,color,uv}=geometry.attributes, {index}=geometry;
    const ia=index?index.getX(i):i,ib=index?index.getX(i+1):i+1,ic=index?index.getX(i+2):i+2;
    const [a,b,c]=this.points;
    projectVertex(matrix,position,ia,this.origin,a);
    projectVertex(matrix,position,ib,this.origin,b);
    projectVertex(matrix,position,ic,this.origin,c);
    for(let axis=0;axis<3;axis++)if(Math.max(a[axis],b[axis],c[axis])<0||
        Math.min(a[axis],b[axis],c[axis])>=SIZE[axis])return;
    const abx=b[0]-a[0],aby=b[1]-a[1],abz=b[2]-a[2];
    const acx=c[0]-a[0],acy=c[1]-a[1],acz=c[2]-a[2];
    const normal=[aby*acz-abz*acy,abz*acx-abx*acz,abx*acy-aby*acx];
    const magnitude=Math.hypot(...normal);
    if(magnitude<1e-8)return;
    let axis=0;
    for(let j=1;j<3;j++)if(Math.abs(normal[j])>Math.abs(normal[axis]))axis=j;
    const u=(axis+1)%3,v=(axis+2)%3;
    const loo=Math.max(0,Math.floor(Math.min(a[u],b[u],c[u])-.23));
    const hio=Math.min(SIZE[u]-1,Math.floor(Math.max(a[u],b[u],c[u])+.23));
    const lop=Math.max(0,Math.floor(Math.min(a[v],b[v],c[v])-.23));
    const hip=Math.min(SIZE[v]-1,Math.floor(Math.max(a[v],b[v],c[v])+.23));
    const denominator=normal[axis], invers=1/denominator;
    const edgeTolerance=.31*Math.abs(invers);
    const ta=edgeTolerance*Math.hypot(b[u]-c[u],b[v]-c[v]);
    const tb=edgeTolerance*Math.hypot(c[u]-a[u],c[v]-a[v]);
    const tc=edgeTolerance*Math.hypot(b[u]-a[u],b[v]-a[v]);
    const emitter=material.emissive??material.color;
    const intensity=material.userData.radianceEmission??material.emissiveIntensity??0;
    const emissive=emitter&&intensity>0&&(emitter.r!==0||emitter.g!==0||emitter.b!==0);
    const tiny=emissive&&Math.abs(denominator)<.24;
    const centerU=Math.floor((a[u]+b[u]+c[u])/3),centerV=Math.floor((a[v]+b[v]+c[v])/3);
    const facing=material.side===BackSide?-1:1;
    const normalBytes=normal.map(n=>byte(.5+.5*facing*n/magnitude));
    const channels=material.vertexColors&&color?color:undefined;
    const map=uv&&material.map, emissionMap=uv&&emissive&&material.emissiveMap;
    const rgb=material.color, metal=byte(material.metalness??0), rough=byte(material.roughness??1);
    const diffuseImage=this.textureCache.get(map), emissiveImage=this.textureCache.get(emissionMap);
    const cell=[0,0,0];
    for(let y=lop;y<=hip;y++)for(let x=loo;x<=hio;x++){
      const du=x+.5-a[u],dv=y+.5-a[v];
      const centroid=tiny&&x===centerU&&y===centerV;
      const j=centroid?1/3:(du*(c[v]-a[v])-dv*(c[u]-a[u]))*invers;
      const k=centroid?1/3:((b[u]-a[u])*dv-(b[v]-a[v])*du)*invers;
      const l=1-j-k;
      if(l< -ta||j< -tb||k< -tc)continue;
      const t=positive(l)+positive(j)+positive(k);
      const wa=positive(l)/t,wb=positive(j)/t,wc=positive(k)/t;
      cell[axis]=Math.floor(a[axis]*wa+b[axis]*wb+c[axis]*wc);
      if(cell[axis]<0||cell[axis]>=SIZE[axis])continue;
      cell[u]=x;cell[v]=y;
      const offset=4*(cell[0]+WIDTH*(cell[1]+HEIGHT*cell[2]));
      const emission=this.emission, old=emission[offset]+emission[offset+1]+emission[offset+2];
      if(old&&!emissive)continue;
      if(emissiveImage||diffuseImage){
        const s=uv.getX(ia)*wa+uv.getX(ib)*wb+uv.getX(ic)*wc;
        const t=uv.getY(ia)*wa+uv.getY(ib)*wb+uv.getY(ic)*wc;
        this.textureCache.sample(map,diffuseImage,s,t,this.diffuseSample);
        this.textureCache.sample(emissionMap,emissiveImage,s,t,this.emissionSample);
      }else{
        this.diffuseSample.fill(1);this.emissionSample.fill(1);
      }
      const er=emissive?encodeEmission(emitter.r*intensity*this.emissionSample[0]):0;
      const eg=emissive?encodeEmission(emitter.g*intensity*this.emissionSample[1]):0;
      const eb=emissive?encodeEmission(emitter.b*intensity*this.emissionSample[2]):0;
      if(old>er+eg+eb)continue;
      if(!this.normal[offset+3])this.occupied++;
      if(!old&&(er||eg||eb))this.emitters++;
      this.normal.set(normalBytes,offset);
      this.normal[offset+3]=material.side===DoubleSide?255:128;
      emission[offset]=er;emission[offset+1]=eg;emission[offset+2]=eb;emission[offset+3]=rough;
      const r=channels?channels.getX(ia)*wa+channels.getX(ib)*wb+channels.getX(ic)*wc:1;
      const g=channels?channels.getY(ia)*wa+channels.getY(ib)*wb+channels.getY(ic)*wc:1;
      const blue=channels?channels.getZ(ia)*wa+channels.getZ(ib)*wb+channels.getZ(ic)*wc:1;
      this.albedo[offset]=byte((rgb?.r??1)*tint.r*r*this.diffuseSample[0]);
      this.albedo[offset+1]=byte((rgb?.g??1)*tint.g*g*this.diffuseSample[1]);
      this.albedo[offset+2]=byte((rgb?.b??1)*tint.b*blue*this.diffuseSample[2]);
      this.albedo[offset+3]=metal;
    }
  }
}
