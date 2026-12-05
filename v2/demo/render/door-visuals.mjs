import {
  BoxGeometry, CylinderGeometry, DynamicDrawUsage, InstancedMesh, MeshStandardMaterial, Object3D,
  RepeatWrapping, SphereGeometry, SRGBColorSpace, TextureLoader, Vector2,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const WOOD_TEXTURES=[
  new URL('../assets/streets/door-wood.webp',import.meta.url).href,
  new URL('../assets/streets/door-wood-normal.webp',import.meta.url).href,
  new URL('../assets/streets/door-wood-roughness.webp',import.meta.url).href,
];

function merge(parts) {
  const geometry=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  return geometry;
}

function woodPart(left,right,bottom,top,depth,vertical,z=0) {
  const part=new BoxGeometry(right-left,top-bottom,depth).translate((left+right)*.5,(bottom+top)*.5,z);
  const {position,uv}=part.attributes;
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),y=position.getY(i);
    uv.setXY(i,vertical?y*1.76+.16:x*1.04+.48,vertical?x*1.04+.48:y*1.76+.16);
  }
  return part;
}

function timberGeometry() {
  const parts=[woodPart(-.499,.499,-.498,.498,.55,true)];
  for(const side of [-1,1]){
    for (const [left,right] of [[-.5,-.402],[.402,.5]])
      parts.push(woodPart(left,right,-.5,.5,.28,true,side*.36));
    for (const [bottom,top] of [[-.5,-.376],[-.077,.013],[.398,.5]])
      parts.push(woodPart(-.402,.402,bottom,top,.28,false,side*.36));
    for (const [bottom,top] of [[-.358,-.094],[.031,.382]]) {
      parts.push(woodPart(-.367,-.353,bottom,top,.09,true,side*.32),
        woodPart(.353,.367,bottom,top,.09,true,side*.32),
        woodPart(-.353,.353,bottom,bottom+.013,.09,false,side*.32),
        woodPart(-.353,.353,top-.013,top,.09,false,side*.32));
    }
  }
  return merge(parts);
}

function glazedFrame() {
  return merge([
    new BoxGeometry(.08,1,1).translate(-.46,0,0),
    new BoxGeometry(.08,1,1).translate(.46,0,0),
    new BoxGeometry(.84,.055,1).translate(0,.4725,0),
    new BoxGeometry(.84,.070,1).translate(0,-.465,0),
    new BoxGeometry(.84,.048,.8).translate(0,-.22,0),
    new BoxGeometry(.028,.73,.68).translate(0,.11,0),
  ]);
}

function hardwareGeometry() {
  const parts=[];
  for(const side of [-1,1]){
    parts.push(
      new BoxGeometry(.054,.146,.008).translate(0,-.018,side*.025),
      new CylinderGeometry(.016,.017,.031,10).rotateX(Math.PI/2).translate(0,.014,side*.043),
      new SphereGeometry(.029,12,8).scale(1,1,.75).translate(0,.014,side*.064),
      ...[-.073,.040].map(y=>new CylinderGeometry(.004,.004,.004,6).rotateX(Math.PI/2).translate(0,y,side*.031)),
    );
  }
  return merge(parts);
}

function rollerMaterial() {
  const material=new MeshStandardMaterial({roughness:.65,metalness:.27});
  material.onBeforeCompile=shader=>{
    shader.vertexShader='varying float vSlatHeight;\n'+shader.vertexShader
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvSlatHeight=uv.y;');
    shader.fragmentShader='varying float vSlatHeight;\n'+shader.fragmentShader
      .replace('#include <color_fragment>',`#include <color_fragment>
        float slat=vSlatHeight*19.;
        float edge=min(fract(slat),1.-fract(slat));
        float seam=1.-smoothstep(.028,.028+clamp(fwidth(slat),.008,.20),edge);
        float rolled=sin(6.283185*slat)*.07*(1.-smoothstep(.18,.48,fwidth(slat)));
        diffuseColor.rgb*=1.+rolled-seam*.37;
      `);
  };
  return material;
}

/** Repeated joinery shares one geometry and material per surface. Only the
 * instance matrices change as the same leaf used by collision moves. */
export class DoorVisuals {
  constructor(view) {
    this.view=view;
    this.placement=new Object3D();
    this.textures=[];
    this.timber=new MeshStandardMaterial({roughness:.87,normalScale:new Vector2(.53,.53)});
    this.frame=new MeshStandardMaterial({roughness:.68,metalness:.11});
    this.glass=new MeshStandardMaterial({roughness:.29,metalness:.21});
    this.roller=rollerMaterial();
    this.brass=new MeshStandardMaterial({color:0x9a7951,roughness:.37,metalness:.56});
    const brass=hardwareGeometry();
    this.parts={
      timber:[[timberGeometry(),this.timber,true],[brass,this.brass,false]],
      glazed:[[glazedFrame(),this.frame,true],[new BoxGeometry(.84,.89,.28).translate(0,.008,0),this.glass,true],[brass,this.brass,false]],
      roller:[[new BoxGeometry(1,1,1),this.roller,true],[new BoxGeometry(.15,.024,.10),this.brass,false]],
    };
  }

  async prepare() {
    if(!this.view)return;
    this.loading??=Promise.allSettled(WOOD_TEXTURES.map(url=>new TextureLoader().loadAsync(url))).then(results=>{
      const loaded=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
      if(this.disposed||loaded.length!==WOOD_TEXTURES.length){
        loaded.forEach(texture=>texture.dispose());
        return;
      }
      const [color,normal,roughness]=loaded;
      color.colorSpace=SRGBColorSpace;
      for(const texture of loaded){
        texture.wrapS=texture.wrapT=RepeatWrapping;
        texture.anisotropy=Math.min(8,this.view.renderer.capabilities.getMaxAnisotropy());
        this.view.renderer.initTexture(texture);
      }
      this.textures=loaded;
      this.timber.map=color;
      this.timber.normalMap=normal;
      this.timber.roughnessMap=roughness;
      this.timber.needsUpdate=true;
    });
    await this.loading;
  }

  stage(plans) {
    const visuals=plans.map(()=>[]),meshes=[],families={timber:[],glazed:[],roller:[]};
    for(const [index,plan] of plans.entries()){
      const family=families[plan.loading?'roller':plan.glass?'glazed':'timber'];
      family.push(index);
      if(plan.sliding)family.push(index);
    }
    for(const [style,indices] of Object.entries(families)){
      if(!indices.length)continue;
      const parts=this.parts[style].map(([geometry,material,shadow],i)=>{
        this.view?.haze?.apply(material);
        const mesh=new InstancedMesh(geometry,material,indices.length);
        mesh.name=`door-${style}-${i}`;
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.frustumCulled=false;
        mesh.receiveShadow=true;
        mesh.castShadow=shadow;
        return mesh;
      });
      meshes.push(...parts);
      const leaf=parts[0],hardware=parts.at(-1),pane=style==='glazed'?parts[1]:null;
      for(const [slot,index] of indices.entries()){
        const plan=plans[index];
        leaf.setColorAt(slot,plan.color);
        pane?.setColorAt(slot,plan.glass);
        visuals[index].push({leaf,pane,hardware,slot});
      }
    }
    return {meshes,visuals};
  }

  render({leaf,pane,hardware,slot},plan,{start,x,z,width,base,top}) {
    const height=top-base, direction=Math.atan2(-z,x);
    const place=(mesh,along,y,scale)=>{
      this.placement.position.set(start[0]+x*along,y,start[2]+z*along);
      this.placement.rotation.y=direction;
      this.placement.scale.set(...scale);
      this.placement.updateMatrix();
      mesh.setMatrixAt(slot,this.placement.matrix);
      mesh.instanceMatrix.needsUpdate=true;
    };
    place(leaf,width*.5,(base+top)*.5,[width,height,plan.leafDepth]);
    if(pane)place(pane,width*.5,(base+top)*.5,[width,height,plan.leafDepth]);
    const hand=plan.loading ? height*.14 : Math.min(height*.48,1.04);
    const along=plan.loading ? .5 : pane ? .957 : .841;
    place(hardware,width*along,base+hand,[1,1,1]);
  }

  invalidateShadows() {
    if(this.view)this.view.renderer.shadowMap.needsUpdate=true;
  }

  dispose() {
    this.disposed=true;
    const parts=Object.values(this.parts).flat();
    for(const resource of new Set(parts.flatMap(([geometry,material])=>[geometry,material])))resource.dispose();
    for(const texture of this.textures)texture.dispose();
  }
}
