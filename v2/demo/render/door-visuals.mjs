import {
  BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, CylinderGeometry, DoubleSide, DynamicDrawUsage, InstancedMesh, Mesh, MeshStandardMaterial, Object3D,
  RepeatWrapping, SphereGeometry, SRGBColorSpace, TextureLoader, Vector2,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { warmUniforms } from './stream-renderer.mjs';
import { skySampling } from './day-sky.mjs';
import { paneReflectionFunctions } from './facade-glazing.mjs';
import { shopRoomFunctions } from './shop-architecture.mjs';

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

function reinforcementGeometry() {
  const planks = [];
  for (const side of [-1, 1]) {
    planks.push(
      woodPart(-.488, .488, .127, .207, .53, false, side * .76).rotateZ(-.025),
      woodPart(-.483, .483, -.227, -.148, .53, false, side * .76).rotateZ(.012),
      woodPart(-.46, .46, -.036, .036, .46, false, side * 1.25).rotateZ(.39)
    );
  }
  return merge(planks);
}

// Tapered splinters on both sides. Sized in leaf coordinates, so the
// marks follow the moving planks while opening and during collapse.
function splitWood(stage,mirror){
  const vertices=[],colors=[];
  const scratch=(x,y,u,v,r,depth,tone)=>{
    for(const side of [-1,1]){
      const z=depth*side;
      const points=[[x-r,y,z],[x+r,y,z],[u,v,z]];
      if((v<y)!==(side<0))points.reverse();
      for(const p of points){vertices.push(...p);colors.push(...tone);}
    }
  };
  for(let i=0;i<stage;i++){
    const cx=(mirror?[.105,-.23,-.047,.195,-.14]:[-.18,.16,.27,-.26,.085])[i];
    const cy=(mirror?[.223,.142,.186,.281,.11]:[.156,.22,.124,.254,.103])[i];
    for(let k=-1;k<=1;k++){
      const x=cx+k*(.037+i*.004),y=cy-k*.012+.022*Math.sin(i+3*k);
      const u=x+Math.sin(i*4+(mirror?2:1))*(.063+.006*k),v=y-.081-.042*Math.cos(i+k);
      scratch(x,y,u,v,.013,.337,[.055,.028,.012]);
      scratch(x-.006,y+.001,u-.002,v+.011,.005,.35,[.69,.418,.184]);
      scratch(x,y,u-.004,y+.03,.008,.337,[.107,.046,.024]);
    }
  }
  const geo=new BufferGeometry();
  geo.setAttribute('position',new Float32BufferAttribute(vertices,3));
  geo.setAttribute('color',new Float32BufferAttribute(colors,3));
  geo.computeVertexNormals();
  return geo;
}

function glazedFrame(shop = false) {
  return merge([
    new BoxGeometry(.08,1,1).translate(-.46,0,0),
    new BoxGeometry(.08,1,1).translate(.46,0,0),
    new BoxGeometry(.84,.055,1).translate(0,.4725,0),
    new BoxGeometry(.84,.070,1).translate(0,-.465,0),
    new BoxGeometry(.84,.048,.8).translate(0,-.22,0),
    new BoxGeometry(.028,.73,.68).translate(0,.11,0),
    ...(shop ? [new BoxGeometry(.84,.229,.64).translate(0,-.3595,0)] : []),
  ]);
}

const knobHeight=.014;
const knobDepth=.064;

export function doorHardwarePosition(plan,{width,base,top}) {
  const height=top-base;
  const along=plan.loading?.5:plan.glass?.957:.841;
  return [width*along,base+(plan.loading?height*.14:Math.min(height*.48,1.04))];
}

export function doorKnobPose(plan,pose,side) {
  const {start,x,z}=pose;
  const [along,y]=doorHardwarePosition(plan,pose);
  const normal=[-z*side,0,x*side];
  return {point:[start[0]+x*along+normal[0]*knobDepth,y+knobHeight,start[2]+z*along+normal[2]*knobDepth],normal};
}

function hardwareGeometry() {
  const parts=[];
  for(const side of [-1,1]){
    parts.push(
      new BoxGeometry(.054,.146,.008).translate(0,-.018,side*.025),
      new CylinderGeometry(.016,.017,.031,10).rotateX(Math.PI/2).translate(0,.014,side*.043),
      new SphereGeometry(.029,12,8).scale(1,1,.75).translate(0,knobHeight,side*knobDepth),
      ...[-.073,.040].map(y=>new CylinderGeometry(.004,.004,.004,6).rotateX(Math.PI/2).translate(0,y,side*.031)),
    );
  }
  return merge(parts);
}

function shopDoorFrame() {
  return merge([
    woodPart(-.5,-.397,-.5,.5,1,true),
    woodPart(.397,.5,-.5,.5,1,true),
    woodPart(-.397,.397,.418,.5,1,false),
    woodPart(-.397,.397,-.5,-.176,.58,true),
    woodPart(-.397,.397,-.5,-.418,1,false),
    woodPart(-.397,.397,-.229,-.142,1,false),
    woodPart(-.026,.026,-.426,-.211,.84,true),
    woodPart(-.020,.020,-.142,.418,.72,true),
  ]);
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

function doorGlass(sky, timber) {
  const material=new MeshStandardMaterial({roughness:.27});
  const shop=timber!==undefined;
  const paneVaryings='varying vec2 vDoorPane; varying float vDoorFace;\n';
  material.customProgramCacheKey=()=>`district-door-glazing-v2/${!!sky}/${timber}`;
  material.onBeforeCompile=shader=>{
    if(sky)Object.assign(shader.uniforms,sky);
    shader.vertexShader=paneVaryings+shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvDoorPane=uv; vDoorFace=abs(normal.z);');
    shader.fragmentShader=paneVaryings+shader.fragmentShader
      .replace('#include <common>',`#include <common>
        ${sky ? skySampling+paneReflectionFunctions : ''}
        ${shop ? shopRoomFunctions : ''}`)
      .replace('#include <opaque_fragment>',`
        if(vDoorFace>.9){
          ${shop ? `if(length(vViewPosition)<56.){
            vec3 eye=normalize(vViewPosition);
            vec3 room=shopDisplayRoom(vec2(1.-vDoorPane.x,vDoorPane.y),eye,normal,${timber});
            ${sky ? 'room*=mix(1.,.26,districtSkyNight);' : ''}
            room+=min(reflectedLight.directSpecular+reflectedLight.indirectSpecular,vec3(.62));
            outgoingLight=mix(room,outgoingLight,smoothstep(22.,56.,length(vViewPosition)));
          }` : ''}
          ${sky ? `if(districtSkyEnabled>.5){
            outgoingLight=paneReflection(outgoingLight,vViewPosition,normal,vDoorPane,1.,${shop ? 'shopGlassReflection()' : 'vec2(.245,.52)'});
          }` : ''}
        }
        #include <opaque_fragment>`);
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
    this.shopTimber=new MeshStandardMaterial({roughness:.75,normalScale:new Vector2(.29,.29)});
    this.frame=new MeshStandardMaterial({roughness:.68,metalness:.11});
    const glass=doorGlass(view?.daySky?.uniforms);
    const shopGlass=doorGlass(view?.daySky?.uniforms,false);
    const timberGlass=doorGlass(view?.daySky?.uniforms,true);
    this.roller=rollerMaterial();
    this.brass=new MeshStandardMaterial({color:0x9a7951,roughness:.37,metalness:.56});
    const brass=hardwareGeometry(),timber=timberGeometry();
    this.splits=new Map();
    this.parts={
      timber:[[timber,this.timber,true],[brass,this.brass,false]],
      pocket:[[timber,this.shopTimber,true],[brass,this.brass,false]],
      glazed:[[glazedFrame(),this.frame,true],[new BoxGeometry(.84,.89,.28).translate(0,.008,0),glass,true],[brass,this.brass,false]],
      'shop-metal':[[glazedFrame(true),this.frame,true],
        [new BoxGeometry(.84,.688,.28).translate(0,.100,0),shopGlass,false],[brass,this.brass,false]],
      'shop-timber':[[shopDoorFrame(),this.shopTimber,true],
        [new BoxGeometry(.795,.561,.26).translate(0,.138,0),timberGlass,false],[brass,this.brass,false]],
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
      this.shopTimber.normalMap=normal;
      this.shopTimber.roughnessMap=roughness;
      this.shopTimber.needsUpdate=true;
    });
    await this.loading;
  }

  // Exterior doors can use a different combination of normal map,
  // roughness and instanced colour. Compile the actual sliding pair once
  // with the active scene lights, without attaching it to a live cell.
  async warmPassage(){
    if(this.disposed||!this.view?.renderer?.compileAsync)return;
    const {meshes}=this.stage([{passage:true,sliding:true,color:new Color(0x608777)}]);
    try{
      await this.compile(meshes);
      if(this.disposed)return;
      for(const mesh of meshes)warmUniforms(this.view.renderer,mesh.material);
    }finally{
      for(const mesh of meshes)mesh.dispose();
    }
  }

  compile(meshes) {
    if(!this.view?.renderer || !meshes.length)return;
    const staged=new Object3D();
    staged.add(...meshes);
    try {
      return this.view.renderer.compileAsync(staged,this.view.camera,this.view.scene);
    } finally {
      staged.clear();
    }
  }

  stage(plans) {
    const visuals=plans.map(()=>[]),meshes=[],families={timber:[],pocket:[],glazed:[],'shop-metal':[],'shop-timber':[],roller:[]};
    for(const [index,plan] of plans.entries()){
      const family=families[plan.passage?'pocket':plan.loading?'roller':plan.glass?plan.joinery??'glazed':'timber'];
      family.push(index);
      if(plan.sliding)family.push(index);
    }
    for(const [style,indices] of Object.entries(families)){
      if(!indices.length)continue;
      const parts=this.parts[style].map(([geometry,material,shadow],i)=>{
        this.view?.haze?.apply(material);
        this.view?.radiance?.apply(material);
        this.view?.detailReveal?.apply(material);
        const mesh=new InstancedMesh(geometry,material,indices.length);
        mesh.name=`door-${style}-${i}`;
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.frustumCulled=false;
        mesh.receiveShadow=true;
        mesh.castShadow=shadow;
        return mesh;
      });
      meshes.push(...parts);
      const leaf=parts[0],hardware=parts.at(-1),pane=parts.length===3?parts[1]:null;
      for(const [slot,index] of indices.entries()){
        const plan=plans[index];
        leaf.setColorAt(slot,plan.color);
        pane?.setColorAt(slot,plan.glass);
        visuals[index].push({leaf,pane,hardware,slot,reverseHandle:!!plan.passage&&visuals[index].length===1});
      }
    }
    return {meshes,visuals};
  }

  render(visual,plan,{start,x,z,width,base,top},tilt=0,reinforced=false,hits=0) {
    const { leaf, pane, hardware, slot } = visual;
    const height=top-base, direction=Math.atan2(-z,x);
    const lean=Math.sin(tilt), lift=Math.cos(tilt);
    const place=(mesh,along,y,scale)=>{
      const vertical=y-base;
      this.placement.position.set(start[0]+x*along-z*vertical*lean,
        base+vertical*lift,start[2]+z*along+x*vertical*lean);
      this.placement.rotation.set(tilt,direction,0,'YXZ');
      this.placement.scale.set(...scale);
      this.placement.updateMatrix();
      mesh.setMatrixAt(slot,this.placement.matrix);
      mesh.instanceMatrix.needsUpdate=true;
    };
    place(leaf,width*.5,(base+top)*.5,[width,height,plan.leafDepth]);
    const marks=plan.passage?Math.floor((hits+(visual.reverseHandle?0:1))/2):hits;
    const stage=plan.glass||plan.loading?0:Math.min(5,marks);
    if(stage!==visual.stage){
      visual.stage=stage;
      if(!stage&&visual.scars){
        visual.scars.removeFromParent();
        visual.scars=undefined;
      }else if(stage){
        const key=stage+(visual.reverseHandle?5:0);
        if(!this.splits.has(key))this.splits.set(key,splitWood(stage,visual.reverseHandle));
        if(!visual.scars){
          this.splitMaterial??=new MeshStandardMaterial({vertexColors:true,roughness:.93});
          visual.scars=new Mesh(this.splits.get(key),this.splitMaterial);
          visual.scars.matrixAutoUpdate=false;
          visual.scars.name='split-wood';
          leaf.add(visual.scars);
        }else visual.scars.geometry=this.splits.get(key);
      }
    }
    if(visual.scars){
      visual.scars.matrix.copy(this.placement.matrix);
      visual.scars.matrixWorldNeedsUpdate=true;
    }
    if (reinforced) {
      if (!visual.boards) {
        this.boardGeometry ??= reinforcementGeometry();
        const boards = new Mesh(this.boardGeometry, this.timber);
        boards.name = 'door-reinforcement';
        boards.castShadow = boards.receiveShadow = true;
        boards.matrixAutoUpdate = false;
        visual.boards = boards;
        leaf.add(boards);
      }
      visual.boards.matrix.copy(this.placement.matrix);
      visual.boards.matrixWorldNeedsUpdate = true;
    } else if (visual.boards) {
      visual.boards.removeFromParent();
      visual.boards = undefined;
    }
    if(pane)place(pane,width*.5,(base+top)*.5,[width,height,plan.leafDepth]);
    const [handleX,handleY]=doorHardwarePosition(plan,{width,base,top});
    const retracted=plan.passage&&Math.hypot(start[0]-plan.hinge[0],start[2]-plan.hinge[2])>
      width*(visual.reverseHandle?1.79:.79);
    place(hardware,visual.reverseHandle?width-handleX:handleX,handleY,
      retracted?[0,0,0]:[1,1,1]);
  }

  // Only damaged cells pay for this batch. Edge fragments leave the middle
  // of the void empty. They have no effect on the existing sill or passage.
  glassEdges(panes,positions){
    const points=[];
    for(const {vertex:v,index} of panes){
      // The glass is recessed from the wall by a kit-specific distance.
      const ax=positions.getX(v),az=positions.getZ(v),ay=positions.getY(v);
      const x=(ax+positions.getX(v+2))*.5,z=(az+positions.getZ(v+2))*.5;
      const y=(ay+positions.getY(v+2))*.5;
      const w=Math.hypot(x-ax,z-az),h=y-ay;
      if(w<.01||h<.01)continue;
      const dx=(x-ax)/w,dz=(z-az)/w;
      const vertex=(u,v)=>points.push(x+dx*u,y+v,z+dz*u);
      for(const s of [-1,1]){
        for(let i=0;i<6;i++){
          const a=((index+37*i+(s+1)*29)%97)/97;
          const u=(i-3)*w/3;
          vertex(u,s*h);
          vertex(u+w*(.16+.15*a),s*h);
          vertex(u+w*(.12+.19*a),s*(h-Math.min(.082,h*.154)*(.25+.75*a)));
        }
        for(const t of [-1,1]){
          vertex(s*w,t*h);
          vertex(s*w,t*h*.73);
          vertex(s*(w-Math.min(.098,.23*w)),t*h*.88);
        }
      }
    }
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(points,3));
    geometry.computeVertexNormals();
    this.shardMaterial??=new MeshStandardMaterial({color:0xbcd8d7,emissive:0x172326,
      metalness:.16,roughness:.22,transparent:true,opacity:.55,side:DoubleSide,depthWrite:false});
    this.shardMaterial.forceSinglePass=true;
    return new Mesh(geometry,this.shardMaterial);
  }

  invalidateShadows() {
    if(this.view)this.view.renderer.shadowMap.needsUpdate=true;
  }

  dispose() {
    this.disposed=true;
    this.boardGeometry?.dispose();
    for(const geo of this.splits.values())geo.dispose();
    this.splitMaterial?.dispose();
    this.shardMaterial?.dispose();
    const parts=Object.values(this.parts).flat();
    for(const resource of new Set(parts.flatMap(([geometry,material])=>[geometry,material])))resource.dispose();
    for(const texture of this.textures)texture.dispose();
  }
}
