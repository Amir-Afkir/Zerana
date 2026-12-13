import * as THREE from 'three';
import { frameTransform, transformPoint } from '../../src/geo/floating-origin.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { projectMercator } from '../../src/geo/mercator.ts';
import { nearMakkah } from '../../src/generation/landmarks/catalog.ts';
import { QUAY_WATERLINE_OFFSET } from '../../src/generation/roads/surface-style.ts';
import { MAX_RELIEF_TILES } from '../hydro/relief-preview.mjs';
import { setWaterLighting, waterLightingUniforms, waterMaterial, waterOptics } from './water-surface-view.mjs';
import { bankWeathering } from './bank-weathering.mjs';
import { detailDither } from './detail-reveal.mjs';
import { CANOPY_CARD_BYTES,CANOPY_INSTANCE_BYTES,distantCanopyMesh } from './distant-canopy.mjs';
import { CANOPY_STRIDE } from '../hydro/canopy-preview.mjs';
import { BAY_SCALE, GROUND_SCALE, ROW_ORIGIN, ROW_SCALE, STYLE_SCALE } from '../buildings/scenery-grid.mjs';
import { windowRevealFunctions } from './window-reveal.mjs';

const MAX_MASK_SIDE = 256;
const MAX_DETAILED_CELLS = 25;
const MAX_JOIN_SUBDIVISIONS = 64;
const WATER_JOIN_OVERLAP_METERS = .10;
const MAX_SCENERY_SECTORS = 16;
const MAX_SCENERY_BYTES = 12 * 1024 * 1024;
const MAX_BUILDING_INDEX_BYTES = 768 * 1024;
const SCENERY_COVERAGE = {cover:'cover',road:'roads',water:'water',buildings:'buildings',trees:'vegetation'};
const REVEALED_LAYERS = ['buildings','vegetation'];
const tileKey = id => `${id.level}/${id.x}/${id.y}`;
const coverageKey = cells => cells.map(tileKey).sort().join(';');

function containsCell(tile, cell) {
  const scale = 2 ** (cell.level - tile.level);
  return scale >= 1 && scale <= MAX_MASK_SIDE && Math.floor(cell.x / scale) === tile.x &&
    Math.floor(cell.y / scale) === tile.y;
}

const SIDES = [
  {dx:-1,dy:0, at:(step) => [step,0]},
  {dx:1,dy:0, at:(step,n) => [step,n]},
  {dx:0,dy:-1, at:(step) => [0,step]},
  {dx:0,dy:1, at:(step,n) => [n,step]},
];

function maskTexture(data, side) {
  const texture = new THREE.DataTexture(data, side, side, THREE.RedFormat);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Mask individual detail cells even when their window is incomplete. */
function syncCoverageMask(record, cells, emptyMask, progress) {
  const tile = record.id;
  const covered = cells.filter(cell => containsCell(tile, cell));
  const partial = progress?.size ? covered.filter(cell=>progress.has(tileKey(cell))) : [];
  const membership = coverageKey(covered);
  const key = partial.length ? membership+'/'+partial.map(cell=>`${tileKey(cell)}=${progress.get(tileKey(cell))}`).sort().join(';') : membership;
  if (key === record.maskKey) return false;
  const previous = record.opaqueKey;
  const previousWidth = record.mask?.image.width;
  record.opaqueKey = partial.length ? coverageKey(covered.filter(cell=>!progress.has(tileKey(cell)))) : membership;
  record.maskKey = key;
  if (!covered.length) {
    record.mask?.dispose();
    record.mask = null;
    record.fullyCovered = false;
    record.coverage.value = emptyMask;
    return previous !== record.opaqueKey || previousWidth !== undefined;
  }
  const level = Math.max(...covered.map(cell => cell.level));
  const side = 2 ** (level - tile.level);
  if (record.mask?.image.width !== side) {
    record.mask?.dispose();
    record.mask = maskTexture(new Uint8Array(side * side), side);
    record.coverage.value = record.mask;
  }
  const data = record.mask.image.data;
  data.fill(0);
  for (const cell of covered) {
    const width = 2 ** (level - cell.level);
    const x = cell.x * width - tile.x * side, y = cell.y * width - tile.y * side;
    const opacity = Math.round((progress?.get(tileKey(cell)) ?? 1)*255);
    for (let row = y; row < y + width; row++) data.fill(opacity, row * side + x, row * side + x + width);
  }
  record.fullyCovered = data.every(value => value === 255);
  record.mask.needsUpdate = true;
  return previous !== record.opaqueKey || previousWidth !== side;
}

function coverageRecord(id, cells, emptyMask, progress) {
  const record = {id, mask:null, maskKey:'', opaqueKey:'', fullyCovered:false, coverage:{value:emptyMask}};
  syncCoverageMask(record,cells,emptyMask,progress);
  return record;
}

function buildingIndexBytes(layer) {
  const {indices}=layer;
  return layer.kind==='buildings'&&(indices instanceof Uint16Array||indices instanceof Uint32Array)
    ? indices.byteLength+indices.length/3*Int32Array.BYTES_PER_ELEMENT : 0;
}

function updateBuildingIndices(layer) {
  const {buildingIndices:state,mask,fullyCovered,mesh}=layer;
  if(!state||fullyCovered)return;
  const {geometry}=mesh, {index}=geometry;
  const {source,texels}=state;
  let count=source.length, changed=false;
  if(!mask) {
    if(geometry.drawRange.count===source.length)return;
    index.array.set(source);
    changed=true;
  } else {
    const {width:side,data}=mask.image;
    if(state.side!==side){
      const {array:uv}=geometry.attributes.uv;
      state.side=side;
      // Stay away from texel boundaries so texture sampling and interpolation
      // still decide the visibility of every triangle that touches a seam.
      const margin=1e-5;
      for(let i=0,t=0;i<source.length;i+=3,t++){
        const a=source[i]*2,b=source[i+1]*2,c=source[i+2]*2;
        const west=Math.floor((Math.min(uv[a],uv[b],uv[c])-margin)*side);
        const north=Math.floor((Math.min(uv[a+1],uv[b+1],uv[c+1])-margin)*side);
        const east=Math.floor((Math.max(uv[a],uv[b],uv[c])+margin)*side);
        const south=Math.floor((Math.max(uv[a+1],uv[b+1],uv[c+1])+margin)*side);
        texels[t]=west===east&&north===south&&west>=0&&east<side&&north>=0&&south<side ? north*side+west : -1;
      }
    }
    count=0;
    const active=index.array;
    for(let i=0,t=0;i<source.length;i+=3,t++){
      if(texels[t]>=0&&data[texels[t]]===255)continue;
      const a=source[i],b=source[i+1],c=source[i+2];
      if(active[count]!==a||active[count+1]!==b||active[count+2]!==c){
        active[count]=a;active[count+1]=b;active[count+2]=c;
        changed=true;
      }
      count+=3;
    }
  }
  geometry.setDrawRange(0,count);
  if(changed&&count){
    const pending=index.updateRanges[0]?.count??0;
    index.clearUpdateRanges();
    index.addUpdateRange(0,Math.max(count,pending));
    index.needsUpdate=true;
  }
}

function reliefGroundColor(anchor) {
  const {u,v}=projectMercator(anchor.geodetic.longitudeRad,anchor.geodetic.latitudeRad);
  return nearMakkah(u,v,10000)?0x9b8876:0x737850;
}

function addWaterReflection(shader, water, weight) {
  Object.assign(shader.uniforms,water.uniforms);
  shader.fragmentShader=shader.fragmentShader
    .replace('void main()',`${waterOptics(water.sky)}
      uniform float sceneryWaterEnabled;
      void main()`)
    .replace('#include <opaque_fragment>',`
      float sceneryWater=sceneryWaterEnabled*smoothstep(.42,.58,${weight});
      if(sceneryWater>0.){
        vec3 n=normalize(mat3(viewMatrix)*vec3(0.,1.,0.));
        vec3 eye=normalize(vViewPosition);
        vec3 wet=reflectedWater(n,eye,waterFresnel(n,eye),0.,0.)*waterNightTint();
        outgoingLight=mix(outgoingLight,wet,sceneryWater);
      }
      #include <opaque_fragment>
    `);
}

function maskMaterial(material, coverage, {facades=false,water,sky,quayElevation,reveal=false}={}) {
  const key = water ? `scenery-water-cover/${Number(!!water.sky)}` :
    facades ? 'scenery-window-grid-v6' : quayElevation!==undefined ? 'scenery-quay-stone-v2' : 'relief-coverage';
  material.customProgramCacheKey = () => reveal ? key+'/detail-reveal' : key;
  material.onBeforeCompile = shader => {
    shader.uniforms.reliefCoverage = coverage;
    shader.vertexShader = 'varying vec2 vReliefUv;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvReliefUv = uv;');
    const coverageTest = reveal ? `
      float detailedCoverage=texture2D(reliefCoverage,vReliefUv).r;
      if(detailedCoverage>=1. || (detailedCoverage>0. && detailedCoverage>=detailThreshold())) discard;` :
      'if (texture2D(reliefCoverage, vReliefUv).r > 0.5) discard;';
    shader.fragmentShader = 'uniform sampler2D reliefCoverage;\nvarying vec2 vReliefUv;\n' + (reveal?detailDither:'') +
      shader.fragmentShader.replace('#include <clipping_planes_fragment>',`#include <clipping_planes_fragment>\n${coverageTest}`);
    if(water)addWaterReflection(shader,water,'diffuseColor.a');
    if(facades){
      shader.uniforms.sceneryNight=sky?.districtSkyNight??{value:0};
      shader.uniforms.sceneryGrid=sky?.districtGrid??{value:new THREE.Vector4(1,1,1,1)};
      shader.vertexShader='attribute vec3 sceneryFacade; varying vec4 vSceneryFacade;\n'+shader.vertexShader
        .replace('#include <begin_vertex>',`#include <begin_vertex>
          vSceneryFacade=vec4(mod(sceneryFacade.x,${BAY_SCALE}.),(sceneryFacade.y-${ROW_ORIGIN}.)/${ROW_SCALE}.,
            sceneryFacade.z,floor(sceneryFacade.x/${BAY_SCALE}.));`);
      shader.fragmentShader='uniform float sceneryNight; uniform vec4 sceneryGrid; varying vec4 vSceneryFacade;\n'+windowRevealFunctions+shader.fragmentShader
        .replace('#include <color_fragment>',`#include <color_fragment>
          vec2 grid=vSceneryFacade.xy;
          float style=floor((vSceneryFacade.z+.5)/${STYLE_SCALE}.);
          float rows=vSceneryFacade.w;
          if(rows>1.){
            float first=(vSceneryFacade.z-style*${STYLE_SCALE}.)/${GROUND_SCALE}.;
            grid.y=grid.y<first ? grid.y/first : 1.+(grid.y-first)*(rows-1.)/(rows-first);
          }
          vec2 bay=fract(grid);
          // UV is constant per footprint. Quantization keeps the pattern
          // stationary across view changes and floating-origin rebases.
          vec2 owner=floor(vReliefUv*16384.+.5);
          float block=fract(dot(owner,vec2(.1031,.0797)));
          float lamp=0.;
          bool traditional=style>1.5&&style<2.5;
          bool shopWindow=(style==4.||style==6.)&&grid.y<1.;
          vec2 halfSize=style<1.5?vec2(.16,.211):traditional?vec2(.14,.245):vec2(.23,.18);
          bool tall=rows>=5.&&style>=2.5;
          bool curtain=style>=5.;
          if(tall)halfSize=curtain?vec2(.39,.349):vec2(.204+.079*block,.262);
          if(shopWindow)halfSize=vec2(.36,.31);
          vec2 footprint=fwidth(grid);
          vec2 aa=clamp(footprint,vec2(.007),vec2(.12));
          float facing=step(.5,style)*step(0.,grid.y)*(1.-smoothstep(.24,.62,max(footprint.x,footprint.y)));
          if(facing>.001){
            vec2 mouth=bay-vec2(.5,shopWindow ? .42 : .51);
            float opening=windowOpeningMask(mouth,halfSize,aa);
            float surround=windowOpeningMask(mouth,halfSize+vec2(.025,.038),aa);
            float orientation=gl_FrontFacing ? 1. : -1.;
            vec3 normalView=normalize(vNormal)*orientation;
            vec3 eye=normalize(vViewPosition);
            vec2 rear=mouth+windowRecessOffset(normalView,eye,vec2(-.37*orientation,.32),traditional ? .18 : .13);
            float sash=windowOpeningMask(rear,halfSize,aa);
            float glass=windowOpeningMask(rear,halfSize-vec2(.021),aa);
            float skyward=smoothstep(-.16,.22,dot(reflect(-eye,normalView),viewMatrix[1].xyz));
            vec3 glazing=mix(vec3(.072,.090,.105),vec3(.23,.30,.34),skyward);
            vec2 room=floor(grid);
            float roomKey=fract(dot(room,vec2(.618,.413))+block*11.31);
            float roomTone=fract((roomKey+block)*(roomKey+3.17)*47.17);
            float closed=step(.73,roomTone)*smoothstep(-.06,.07,rear.y-.19+roomKey*.38);
            glazing*=.48+.38*roomKey;
            glazing=mix(glazing,vec3(.244,.203,.146),closed*.68);
            float transom=1.-smoothstep(.016,.016+aa.y,abs(rear.y-.11));
            float mullion=1.-smoothstep(.016,.016+aa.x,abs(rear.x));
            glass*=1.-max(mullion,transom*.82)*.84;
            int feeder=int(step(.5,vReliefUv.x)+2.*step(.5,vReliefUv.y));
            lamp=sceneryNight*sceneryGrid[feeder]*step(.91,roomTone)*step(.19,block)*opening*glass*facing;
            vec3 wall=diffuseColor.rgb;
            if(rows>=3.){
              float ledge=1.-smoothstep(.03,.04+aa.y,abs(bay.y-.08));
              float cap=1.-smoothstep(.05,.07+aa.y,abs(grid.y-rows+.14));
              float band=1.-smoothstep(.056,.067+aa.y,abs(grid.y-1.09));
              float pier=1.-smoothstep(.034,.051+aa.x,min(bay.x,1.-bay.x));
              float grime=1.-smoothstep(.08,1.7,grid.y);
              float relief=1.-.18*ledge+.27*cap-.24*band-.26*grime;
              relief+=pier*(curtain ? -.48 : .12);
              if(curtain)wall=mix(wall,vec3(.071,.098,.127),.64);
              wall*=mix(1.,relief,facing);
            }
            vec3 joinery=mix(wall*.69,glazing,glass);
            vec3 inset=mix(windowJambColor(wall,rear,halfSize),joinery,sash);
            diffuseColor.rgb=mix(wall,wall*1.12,surround*facing);
            diffuseColor.rgb=mix(diffuseColor.rgb,inset,opening*facing);
          }
        `).replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
          totalEmissiveRadiance+=vec3(.40,.28,.14)*lamp;`);
    }
    if(quayElevation!==undefined){
      shader.uniforms.quayElevation={value:quayElevation};
      shader.vertexShader='attribute vec2 sceneryQuay; uniform float quayElevation; varying vec3 vSceneryQuay;\n'+shader.vertexShader
        .replace('#include <begin_vertex>',`#include <begin_vertex>
          vSceneryQuay=vec3(sceneryQuay.x,position.y+quayElevation,sceneryQuay.y*(1.-step(.65,abs(normal.y))));`);
      shader.fragmentShader='varying vec3 vSceneryQuay;\n'+bankWeathering+shader.fragmentShader
        .replace('#include <color_fragment>',`#include <color_fragment>
          vec2 course=vSceneryQuay.xy/vec2(.88,.39);
          vec2 phaseWidth=fwidth(course);
          if(vSceneryQuay.z>.5){
            float row=floor(course.y);
            course.x+=.5*mod(row,2.)+.13*sin(row*1.61);
            vec2 edge=min(fract(course),1.-fract(course));
            vec2 joint=smoothstep(vec2(.025),vec2(.025)+clamp(phaseWidth,vec2(.004),vec2(.2)),edge);
            float grain=fract(sin(dot(floor(course),vec2(17.37,61.29)))*4199.7);
            float detail=1.-smoothstep(.20,.65,max(phaseWidth.x,phaseWidth.y));
            vec3 tint;
            if(vSceneryQuay.z>${QUAY_WATERLINE_OFFSET/2}.){
              float waterline=vSceneryQuay.z-${QUAY_WATERLINE_OFFSET}.;
              tint=zeranaBankTint(zeranaBankWeathering(waterline,zeranaQuayRunoff(vSceneryQuay.x,waterline)));
            }else{
              float footing=1.-smoothstep(0.,.68,vSceneryQuay.z-1.);
              tint=vec3(mix(1.,.86,footing));
            }
            diffuseColor.rgb*=mix(1.,mix(.69,.88+.23*grain,joint.x*joint.y),detail)*tint;
          }
        `);
    }
  };
  return material;
}

function reliefMaterial(packet, coverage) {
  return maskMaterial(new THREE.MeshStandardMaterial({
    color: packet.water ? 0x527783 : reliefGroundColor(packet.anchor), roughness: 1,
  }), coverage);
}

function makeSceneryLayer(layer, id, cells, emptyMask, canopies, water, anchor, compactBuildings, progress) {
  if (layer.canopies!==undefined) {
    if (layer.kind!=='trees') return null;
    const record=coverageRecord(id,cells,emptyMask,progress);
    const material=maskMaterial(new THREE.MeshLambertMaterial({side:THREE.DoubleSide,alphaTest:.29}),
      record.coverage,{reveal:true});
    const mesh=distantCanopyMesh(layer.canopies,material,canopies);
    if (!mesh) {record.mask?.dispose();material.dispose();return null;}
    mesh.name='scenery-trees';
    return {...record,kind:'trees',mesh,trees:mesh.count,triangles:mesh.count*mesh.geometry.index.count/3};
  }
  const {kind,positions,normals,uvs,indices,colors,map,facades,quay} = layer;
  const count = positions?.length / 3;
  if (!Object.hasOwn(SCENERY_COVERAGE, kind) || !(positions instanceof Float32Array) ||
      !(normals instanceof Float32Array) || !(uvs instanceof Float32Array) || !(colors instanceof Uint8Array) ||
      !(indices instanceof Uint16Array || indices instanceof Uint32Array) ||
      !Number.isInteger(count) || count < 3 || !indices.length || indices.length % 3 ||
      normals.length !== positions.length || colors.length !== positions.length || uvs.length !== count * 2) return null;
  if (map && (kind !== 'cover' || !Number.isInteger(map.size) || map.size < 1 || map.size > 256 ||
    !(map.rgba instanceof Uint8Array) || map.rgba.length !== map.size ** 2 * 4)) return null;
  if(facades && (kind!=='buildings' || !(facades instanceof Uint16Array) || facades.length!==positions.length)) return null;
  if(quay && (kind!=='road' || !(quay instanceof Float32Array) || quay.length!==count*2)) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  if(facades)geometry.setAttribute('sceneryFacade',new THREE.BufferAttribute(facades,3));
  if(quay)geometry.setAttribute('sceneryQuay',new THREE.BufferAttribute(quay,2));
  const buildingIndices=compactBuildings ? {source:indices,texels:new Int32Array(indices.length/3),side:0} : null;
  const index=new THREE.BufferAttribute(buildingIndices ? indices.slice() : indices,1);
  geometry.setIndex(index);
  if(buildingIndices){
    index.setUsage(THREE.DynamicDrawUsage);
    geometry.setDrawRange(0,indices.length);
  }
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  const texture = map ? new THREE.DataTexture(map.rgba, map.size, map.size) : null;
  if (texture) {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
  }
  const record = coverageRecord(id, cells, emptyMask, progress), {coverage} = record;
  const waterCover = map?.water === true;
  const material = kind === 'water' ? waterMaterial({packet:{id}},coverage,{daySky:water.sky}) : maskMaterial(new THREE.MeshLambertMaterial({
      color: 0xffffff, map: texture, vertexColors: true, side: THREE.DoubleSide,
      ...(kind === 'cover' ? {polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1} : {}),
    }), coverage, {facades:!!facades,water:waterCover ? water : undefined,sky:id.level===16?water.sky?.uniforms:undefined,
      quayElevation:quay ? anchor.geodetic.ellipsoidHeightMeters : undefined,
      reveal:layer.kind==='buildings'||layer.kind==='trees'});
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `scenery-${kind}`;
  const complete = kind === 'cover' && layer.complete === true;
  const result={...record, kind, mesh, texture, waterCover, triangles: indices.length / 3, complete,buildingIndices,
    subdivisions: complete ? Math.sqrt(count) - 1 : 0};
  updateBuildingIndices(result);
  return result;
}

function removeSceneryLayer({ mesh, mask, texture }) {
  mesh.removeFromParent();
  mesh.geometry.dispose();
  mesh.material.dispose();
  if (mesh.isInstancedMesh) mesh.dispose();
  mask?.dispose();
  texture?.dispose();
}

function place(mesh, from, world) {
  const {rotation:r, translationMeters:t} = frameTransform(from, world);
  mesh.matrix.set(r[0], r[1], r[2], t[0], r[3], r[4], r[5], t[1], r[6], r[7], r[8], t[2], 0, 0, 0, 1);
  mesh.matrixWorldNeedsUpdate = true;
}

function waterTexel(map, u, v) {
  const col = Math.min(map.width-1,Math.max(0,Math.floor(u*map.width)));
  const row = Math.min(map.height-1,Math.max(0,Math.floor(v*map.height)));
  return map.data[(row*map.width+col)*4+3];
}

function sampleRelief({id, subdivisions:n, valid, mesh}, u, v) {
  const scale = 2 ** id.level;
  let x = (u * scale - id.x);
  if (x < -1) x += scale;
  if (x > 2) x -= scale;
  x = Math.min(n, Math.max(0, x * n));
  const y = Math.min(n, Math.max(0, (v * scale - id.y) * n));
  const col = Math.min(n - 1, Math.floor(x)), row = Math.min(n - 1, Math.floor(y));
  const dx = x - col, dy = y - row, a = row * (n + 1) + col;
  const corners = dx + dy <= 1 ? [a, a + 1, a + n + 1] : [a + n + 2, a + 1, a + n + 1];
  if (valid && corners.some(index => !valid[index])) return null;
  const weights = dx + dy <= 1 ? [1 - dx - dy, dx,dy] : [dx + dy - 1,1 - dy,1 - dx];
  const positions = mesh.geometry.attributes.position.array;
  const coordinate = axis => corners.reduce((sum,index,i) => sum + positions[index * 3 + axis] * weights[i], 0);
  return [coordinate(0), coordinate(1), coordinate(2)];
}

function joinedEdge(packet, side, tile, anchor = tile.anchor) {
  const {id, subdivisions:n} = packet;
  const scale = 2 ** id.level, frame = frameTransform(anchor, packet.anchor);
  const waterMap = tile.waterCover ? tile.texture.image : null, tileScale = 2 ** tile.id.level;
  const positions = [], indices = [], coordinates = [];
  const waterWeights = tile.complete ? [] : null;
  const point = step => {
    const [row,col] = side.at(step,n);
    const u = (id.x + col / n) / scale, v = (id.y + row / n) / scale;
    const sample = sampleRelief(tile,u,v);
    if (!sample) return null;
    let wet = 0;
    if (waterMap) {
      const x = u*tileScale-tile.id.x, y = v*tileScale-tile.id.y;
      const localX = x-Math.round((x-.5)/tileScale)*tileScale;
      wet = waterTexel(waterMap,localX,y);
      // Bridge subpixel gaps left by the two independently rasterized edges.
      sample[1] += WATER_JOIN_OVERLAP_METERS*wet/255;
    }
    const coarse = transformPoint(sample,frame);
    const offset = (row * (n + 1) + col) * 3;
    const detailed = packet.positions.subarray(offset,offset+3);
    return {coarse, detailed, u, v, wet, gap: Math.hypot(coarse[0]-detailed[0],coarse[1]-detailed[1],coarse[2]-detailed[2])};
  };
  let previous = point(0);
  for (let step = 1; step <= n; step++) {
    const current = point(step);
    if (previous && current && Math.max(previous.gap,current.gap) > 0.01) {
      const a = positions.length / 3;
      positions.push(...previous.detailed,...previous.coarse,...current.detailed,...current.coarse);
      coordinates.push(previous.u,previous.v,current.u,current.v);
      waterWeights?.push(previous.wet,current.wet);
      indices.push(a,a + 1,a + 2,a + 1,a + 3,a + 2);
    }
    previous = current;
  }
  if (!indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return {anchor:packet.anchor, positions:geometry.attributes.position.array, normals:geometry.attributes.normal.array,
    coordinates,waterWeights};
}

function joinGeometry(quadCapacity) {
  const geometry = new THREE.BufferGeometry();
  const indices = new Uint16Array(quadCapacity * 6);
  for (let quad = 0; quad < quadCapacity; quad++) {
    const a = quad * 4, i = quad * 6;
    indices.set([a,a+1,a+2,a+1,a+3,a+2],i);
  }
  geometry.setIndex(new THREE.BufferAttribute(indices,1));
  for (const name of ['position','normal']) {
    geometry.setAttribute(name,new THREE.BufferAttribute(new Float32Array(quadCapacity*12),3).setUsage(THREE.DynamicDrawUsage));
  }
  geometry.setAttribute('waterEdge',new THREE.BufferAttribute(new Uint8Array(quadCapacity*4),1,true).setUsage(THREE.DynamicDrawUsage));
  geometry.boundingBox = new THREE.Box3();
  geometry.boundingSphere = new THREE.Sphere();
  return geometry;
}

function updateJoinGeometry(geometry, edges, world, quads) {
  const {position,normal} = geometry.attributes, bounds = geometry.boundingBox;
  const rotation = new THREE.Matrix3(), translation = new THREE.Vector3(), point = new THREE.Vector3();
  bounds.makeEmpty();
  let offset = 0;
  for (const edge of edges) {
    const frame = frameTransform(edge.anchor,world), {positions,normals} = edge;
    rotation.set(...frame.rotation);
    translation.fromArray(frame.translationMeters);
    for (let i = 0; i < positions.length; i += 3) {
      point.fromArray(positions,i).applyMatrix3(rotation).add(translation);
      point.toArray(position.array,offset+i);
      bounds.expandByPoint(point);
      point.fromArray(normals,i).applyMatrix3(rotation).toArray(normal.array,offset+i);
    }
    offset += positions.length;
  }
  bounds.getBoundingSphere(geometry.boundingSphere);
  geometry.setDrawRange(0,quads*6);
  for (const attribute of [position,normal]) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0,offset);
    attribute.needsUpdate = true;
  }
}

/** A separately owned render-only layer. None of its meshes can become colliders. */
export class ReliefHorizon {
  constructor(scene, haze, canopies, daySky) {
    this.scene = scene;
    this.haze = haze;
    this.canopies = canopies;
    this.fogForward=new THREE.Vector3();
    this.fogEye=new THREE.Vector3();
    this.root = new THREE.Group();
    this.root.name = 'relief-horizon';
    this.root.matrixAutoUpdate = false;
    this.tiles = new Map();
    this.cells = [];
    this.detailedPackets = [];
    this.coverageKey = '';
    this.reliefCoverage = [];
    this.reliefCoverageKey = '';
    this.world = null;
    this.emptyMask = null;
    this.join = null;
    this.joinAnchor = null;
    this.joinEdges = [];
    this.joinEdgesByPacket = new WeakMap();
    this.sceneryRoot = new THREE.Group();
    this.sceneryRoot.name = 'scenery-horizon';
    this.sceneryRoot.matrixAutoUpdate = false;
    this.root.add(this.sceneryRoot);
    this.scenery = new Map();
    this.sceneryBytes = 0;
    this.buildingIndexBytes = 0;
    this.sceneryCoverage = new Map();
    this.sceneryLayers = {roads:true,water:true};
    this.sceneryLighting = null;
    this.waterCover = {sky:daySky,uniforms:{...waterLightingUniforms(daySky),sceneryWaterEnabled:{value:1}}};
  }

  elevationAt(u,v) {
    if(!this.world)return;
    for(const tile of this.tiles.values()){
      const scale=2**tile.id.level;
      if(Math.floor(u*scale)!==tile.id.x||Math.floor(v*scale)!==tile.id.y)continue;
      const position=sampleRelief(tile,u,v);
      if(position)return ecefToGeodetic(threeLocalToEcef(position,tile.anchor)).ellipsoidHeightMeters;
    }
  }

  install(packets, world) {
    if (!world || !packets.length) return;
    this.sync(world, this.cells, this.detailedPackets);
    if (!this.emptyMask) this.emptyMask = maskTexture(new Uint8Array(1), 1);
    if (!this.root.parent) this.scene.add(this.root);
    let changed = false;
    for (const packet of packets.slice(0, MAX_RELIEF_TILES)) {
      const key = tileKey(packet.id), old = this.tiles.get(key);
      if (old && old.revision === packet.revision) {
        this.tiles.delete(key);
        this.tiles.set(key, old);
        continue;
      }
      if (old) this.remove(key);
      while (this.tiles.size >= MAX_RELIEF_TILES) this.remove(this.tiles.keys().next().value);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(packet.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(packet.normals, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(packet.uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(packet.indices, 1));
      const record = coverageRecord(packet.id, this.reliefCoverage, this.emptyMask);
      const material = reliefMaterial(packet, record.coverage);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.visible = !record.fullyCovered;
      place(mesh, packet.anchor, world);
      this.root.add(mesh);
      this.tiles.set(key, {...record, revision:packet.revision, anchor:packet.anchor, subdivisions:packet.subdivisions,
        valid:packet.valid, mesh});
      changed = true;
    }
    if (changed) this.joinDetail();
  }

  syncReliefCoverage() {
    const cells = this.cells.slice();
    if (this.sceneryRoot.visible && this.sceneryLayers.cover !== false) for (const sector of this.scenery.values()) {
      if (sector.layers.some(layer => layer.complete)) cells.push(sector.id);
    }
    const key = coverageKey(cells);
    if (key === this.reliefCoverageKey) return;
    this.reliefCoverageKey = key;
    this.reliefCoverage = cells;
    for (const record of this.tiles.values()) {
      syncCoverageMask(record,cells,this.emptyMask);
      record.mesh.visible = !record.fullyCovered;
    }
  }

  sceneryEvictions(packet, bytes, old, world, focus, wanted) {
    let count = this.scenery.size + (old ? 0 : 1);
    let total = this.sceneryBytes + bytes - (old?.bytes ?? 0);
    if (count <= MAX_SCENERY_SECTORS && total <= MAX_SCENERY_BYTES) return [];
    const priority = sector => {
      const [x,,z] = sector.group ? sector.group.matrix.elements.slice(12,15) : frameTransform(sector.anchor, world).translationMeters;
      return {protected:this.cells.some(cell => containsCell(sector.id,cell)), wanted:!!wanted?.has(tileKey(sector.id)),
        distance:(x-focus[0])**2+(z-focus[2])**2};
    };
    const compare = (a,b) => Number(b.protected)-Number(a.protected) || Number(b.wanted)-Number(a.wanted) || a.distance-b.distance;
    const next = priority(packet), victims = [];
    const residents = [...this.scenery].filter(([,sector]) => sector !== old)
      .map(([key,sector]) => ({key,bytes:sector.bytes,...priority(sector)})).sort((a,b) => compare(b,a));
    for (const resident of residents) {
      if (compare(next,resident) >= 0) break;
      victims.push(resident.key);
      count--;
      total -= resident.bytes;
      if (count <= MAX_SCENERY_SECTORS && total <= MAX_SCENERY_BYTES) return victims;
    }
    return null;
  }

  installScenery(packets, world, focus = [0,0,0], wanted, prepare) {
    if (!world || !Array.isArray(packets) || !packets.length || this.sceneryPreparation) return;
    this.sync(world, this.cells, this.detailedPackets);
    if (!this.emptyMask) this.emptyMask = maskTexture(new Uint8Array(1), 1);
    if (!this.root.parent) this.scene.add(this.root);
    let changed = false;
    for (const packet of packets.slice(0, MAX_SCENERY_SECTORS)) {
      if (!packet?.id || !packet.anchor || typeof packet.revision !== 'string' || !Array.isArray(packet.layers) ||
        !packet.layers.length || packet.layers.length > 5 || packet.layers.some(layer => !layer)) continue;
      const key = tileKey(packet.id), old = this.scenery.get(key);
      if (old?.revision === packet.revision || (old && packet.skyline)) continue;
      const bytes = packet.layers.reduce((sum, layer) => sum + (layer.positions?.byteLength ?? 0) +
        (layer.normals?.byteLength ?? 0) + (layer.indices?.byteLength ?? 0) + (layer.colors?.byteLength ?? 0) +
        (layer.uvs?.byteLength ?? 0) + (layer.map?.rgba?.byteLength ?? 0) + (layer.facades?.byteLength ?? 0) + (layer.quay?.byteLength ?? 0) +
        // Instance matrices, colours and ownership replace the transferred placement rows.
        (layer.canopies instanceof Float32Array ? CANOPY_CARD_BYTES+layer.canopies.length/CANOPY_STRIDE*CANOPY_INSTANCE_BYTES : 0), 0);
      if (bytes <= 0 || bytes > MAX_SCENERY_BYTES || new Set(packet.layers.map(layer => layer.kind)).size !== packet.layers.length) continue;
      const victims = this.sceneryEvictions(packet,bytes,old,world,focus,wanted);
      if (!victims) continue;
      const group = new THREE.Group(), layers = [];
      const indexCost=packet.layers.reduce((sum,layer)=>sum+buildingIndexBytes(layer),0);
      const freeIndexBytes=MAX_BUILDING_INDEX_BYTES-this.buildingIndexBytes+(old?.indexCost??0)+
        victims.reduce((sum,id)=>sum+(this.scenery.get(id)?.indexCost??0),0);
      const indexBytes=indexCost<=freeIndexBytes ? indexCost : 0;
      group.name = `scenery-sector-${key}`;
      group.matrixAutoUpdate = false;
      place(group, packet.anchor, world);
      for (const layer of packet.layers) {
        const name = SCENERY_COVERAGE[layer.kind];
        const cells = this.sceneryCoverage.get(name)?.cells ?? [];
        const record = makeSceneryLayer(layer, packet.id, cells, this.emptyMask, this.canopies,this.waterCover,packet.anchor,
          indexBytes>0&&layer.kind==='buildings',REVEALED_LAYERS.includes(name)?this.detailProgress:undefined);
        if (!record) break;
        this.haze?.apply(record.mesh.material,record.waterCover);
        if (record.kind === 'water') setWaterLighting(record.mesh.material.uniforms,this.sceneryLighting);
        // The parent sector owns placement and refreshes the world transform on rebases.
        record.mesh.matrixAutoUpdate = false;
        record.mesh.visible = !record.fullyCovered && this.sceneryLayers[SCENERY_COVERAGE[layer.kind]] !== false;
        group.add(record.mesh);
        layers.push(record);
      }
      if (layers.length !== packet.layers.length) {
        layers.forEach(removeSceneryLayer);
        continue;
      }
      const publish=()=>{
        if (old) this.removeScenery(key);
        for (const victim of victims) this.removeScenery(victim);
        this.sceneryRoot.add(group);
        this.scenery.set(key, {id:packet.id, skyline:!!packet.skyline, revision:packet.revision, anchor:packet.anchor, group, layers, bytes,indexCost:indexBytes});
        this.sceneryBytes += bytes;
        this.buildingIndexBytes += indexBytes;
      };
      if (prepare) {
        const job={key};
        this.sceneryPreparation=job;
        const discard=()=>layers.forEach(removeSceneryLayer);
        return Promise.resolve().then(()=>this.sceneryPreparation===job && prepare(group)).then(()=>{
          if(this.sceneryPreparation!==job){discard();return;}
          this.sceneryPreparation=null;
          place(group,packet.anchor,this.world);
          for(const layer of layers){
            const name=SCENERY_COVERAGE[layer.kind];
            const cells=this.sceneryCoverage.get(name)?.cells??[];
            this.syncSceneryMask(layer,cells,REVEALED_LAYERS.includes(name)?this.detailProgress:undefined);
            if(layer.kind==='water')setWaterLighting(layer.mesh.material.uniforms,this.sceneryLighting);
            this.updateLayerVisibility(layer);
          }
          publish();
          this.syncReliefCoverage();
          this.joinDetail();
        },()=>{
          if(this.sceneryPreparation===job)this.sceneryPreparation=null;
          discard();
        });
      }
      publish();
      changed = true;
    }
    if (changed) {
      this.syncReliefCoverage();
      this.joinDetail();
    }
  }

  sync(world, visibleCells, detailedPackets = [], detailCoverage, detailProgress) {
    if (!world) return;
    const cells = visibleCells ?? [], key = cells === this.cells ? this.coverageKey : coverageKey(cells);
    const moved = this.world !== world, coverageChanged = key !== this.coverageKey;
    const newDetail = detailedPackets !== this.detailedPackets && (detailedPackets.length !== this.detailedPackets.length ||
      detailedPackets.some((packet,i) => packet !== this.detailedPackets[i]));
    if (moved) {
      this.world = world;
      for (const record of this.tiles.values()) place(record.mesh, record.anchor, world);
      for (const record of this.scenery.values()) place(record.group, record.anchor, world);
      if (this.join) place(this.join,this.joinAnchor,world);
    }
    if (coverageChanged) {
      this.coverageKey = key;
      this.cells = cells.slice();
      this.syncReliefCoverage();
    }
    if (newDetail) this.detailedPackets = detailedPackets.slice();
    if (coverageChanged || newDetail) this.joinDetail();
    if (detailCoverage !== undefined) this.syncSceneryCoverage(detailCoverage,detailProgress);
  }

  syncSceneryCoverage(detailCoverage,detailProgress) {
    for (const name of Object.values(SCENERY_COVERAGE)) {
      const cells = detailCoverage[name] ?? [], key = coverageKey(cells);
      if ((this.sceneryCoverage.get(name)?.key ?? '') === key) continue;
      this.sceneryCoverage.set(name, {key, cells: cells.slice()});
      for (const sector of this.scenery.values()) {
        const layer = sector.layers.find(record => SCENERY_COVERAGE[record.kind] === name);
        if (!layer) continue;
        this.syncSceneryMask(layer,cells,REVEALED_LAYERS.includes(name)?detailProgress:undefined);
      }
    }
    this.syncSceneryReveal(detailProgress);
  }

  syncSceneryMask(layer,cells,progress) {
    const previous = layer.maskKey;
    if (syncCoverageMask(layer,cells,this.emptyMask,progress)) updateBuildingIndices(layer);
    if (layer.maskKey!==previous) this.updateLayerVisibility(layer);
  }

  syncSceneryReveal(progress) {
    if (!progress?.size && !this.detailProgress) return;
    this.detailProgress = progress?.size ? progress : undefined;
    for (const name of REVEALED_LAYERS) {
      const cells = this.sceneryCoverage.get(name)?.cells ?? [];
      for (const sector of this.scenery.values()) {
        const layer = sector.layers.find(record=>SCENERY_COVERAGE[record.kind]===name);
        if (layer) this.syncSceneryMask(layer,cells,progress);
      }
    }
  }

  detailEdges() {
    if (!this.detailedPackets.length || !this.cells.length) return [];
    const active = new Set(this.cells.map(tileKey));
    const reliefLevel = this.tiles.values().next().value?.id.level;
    const covers = [];
    if (this.sceneryRoot.visible && this.sceneryLayers.cover !== false) {
      for (const {anchor,layers} of this.scenery.values()) {
        const cover = layers.find(layer => layer.complete && Number.isInteger(layer.subdivisions) && layer.subdivisions > 0);
        if (cover) covers.push({cover,anchor});
      }
      covers.sort((a,b) => b.cover.id.level - a.cover.id.level);
    }
    const edges = [];
    for (const packet of this.detailedPackets.slice(0,MAX_DETAILED_CELLS)) {
      const {id} = packet;
      if (!active.has(tileKey(id)) || packet.subdivisions > MAX_JOIN_SUBDIVISIONS) continue;
      let byTile = this.joinEdgesByPacket.get(packet);
      if (!byTile) this.joinEdgesByPacket.set(packet,byTile = new WeakMap());
      const wrap = 2 ** id.level;
      const reliefScale = reliefLevel !== undefined && id.level >= reliefLevel ? 2 ** (id.level - reliefLevel) : 0;
      for (const side of SIDES) {
        const x = (id.x + side.dx + wrap) % wrap, y = id.y + side.dy;
        const neighbour = {level:id.level,x,y};
        if (y < 0 || y >= wrap || active.has(tileKey(neighbour))) continue;
        // The coverage mask exposes the lifted scenery mesh beyond this edge.
        // Join those actual triangles to avoid exposing a seam above the raw DEM.
        const scenery = covers.find(({cover}) => containsCell(cover.id,neighbour));
        const tile = scenery?.cover ?? (reliefScale ? this.tiles.get(tileKey({
          level:reliefLevel,x:Math.floor(x / reliefScale),y:Math.floor(y / reliefScale),
        })) : undefined);
        if (!tile) continue;
        let bySide = byTile.get(tile);
        if (!bySide) byTile.set(tile,bySide = new Map());
        if (!bySide.has(side)) bySide.set(side,joinedEdge(packet,side,tile,scenery?.anchor));
        const edge = bySide.get(side);
        if (edge) edges.push(edge);
      }
    }
    return edges;
  }

  joinDetail() {
    const edges = this.detailEdges();
    const unchanged = edges.length === this.joinEdges.length && edges.every((edge,i) => edge === this.joinEdges[i]);
    if (!edges.length) {
      this.joinEdges = edges;
      this.join?.removeFromParent();
      return;
    }
    const color = reliefGroundColor(this.detailedPackets[0].anchor);
    if (unchanged) {
      this.join.material.color.setHex(color);
      this.syncJoinWater();
      return;
    }
    this.joinEdges = edges;
    const quads = edges.reduce((sum,edge) => sum+edge.positions.length/12,0);
    // The bounded detail window fits in a Uint16 index. Grow buffers only when the perimeter needs more space.
    const capacity = Math.max(256,2 ** Math.ceil(Math.log2(quads)));
    if (!this.join) {
      const material=new THREE.MeshStandardMaterial({color,roughness:1,side:THREE.DoubleSide});
      material.customProgramCacheKey=()=>`relief-join-water/${Number(!!this.waterCover.sky)}`;
      material.onBeforeCompile=shader=>{
        shader.vertexShader='attribute float waterEdge; varying float vWaterEdge;\n'+shader.vertexShader
          .replace('#include <begin_vertex>','#include <begin_vertex>\nvWaterEdge=waterEdge;');
        shader.fragmentShader='varying float vWaterEdge;\n'+shader.fragmentShader;
        addWaterReflection(shader,this.waterCover,'vWaterEdge');
      };
      this.join = new THREE.Mesh(joinGeometry(capacity),material);
      this.join.matrixAutoUpdate = false;
    } else if (this.join.geometry.index.count < quads*6) {
      this.join.geometry.dispose();
      this.join.geometry = joinGeometry(capacity);
    }
    this.join.material.color.setHex(color);
    this.joinAnchor = this.world;
    place(this.join,this.joinAnchor,this.world);
    updateJoinGeometry(this.join.geometry,edges,this.joinAnchor,quads);
    this.syncJoinWater();
    if (!this.join.parent) this.root.add(this.join);
  }

  syncJoinWater() {
    if(!this.join||!this.joinEdges.length)return;
    const {waterEdge}=this.join.geometry.attributes;
    const maps=new Map();
    if(this.sceneryRoot.visible&&this.sceneryLayers.cover!==false)for(const sector of this.scenery.values()){
      const cover=sector.layers.find(layer=>layer.waterCover);
      if(cover)maps.set(tileKey(sector.id),cover.texture.image);
    }
    const levels=[...new Set([...maps.keys()].map(key=>Number(key.split('/')[0])))].sort((a,b)=>b-a);
    let offset=0;
    for(const {coordinates,waterWeights} of this.joinEdges){
      for(let i=0;i<coordinates.length;i+=2){
        let wet=waterWeights?.[i/2]??0;
        if(!waterWeights)for(const level of levels){
          const n=2**level, u=(coordinates[i]%1)*n, v=coordinates[i+1]*n;
          const x=Math.floor(u), y=Math.floor(v), map=maps.get(tileKey({level,x,y}));
          if(!map)continue;
          wet=waterTexel(map,u-x,v-y);
          break;
        }
        waterEdge.array[offset++]=wet;
        waterEdge.array[offset++]=wet;
      }
    }
    waterEdge.needsUpdate=true;
  }

  setVisible(visible) { this.root.visible = visible; }

  setPhotoReference(enabled) {
    if (this.sceneryRoot.visible === !enabled) return;
    this.sceneryRoot.visible = !enabled;
    this.syncReliefCoverage();
    this.joinDetail();
  }

  setSceneryLayers(options) {
    if (Object.entries(options).every(([name,enabled]) => this.sceneryLayers[name] === enabled)) return;
    Object.assign(this.sceneryLayers, options);
    this.waterCover.uniforms.sceneryWaterEnabled.value=Number(this.sceneryLayers.water!==false);
    for (const sector of this.scenery.values()) for (const layer of sector.layers) {
      this.updateLayerVisibility(layer);
    }
    this.syncReliefCoverage();
    if(Object.hasOwn(options,'cover'))this.joinDetail();
  }

  setSceneryLighting(lighting) {
    if (this.sceneryLighting === lighting) return;
    this.sceneryLighting = lighting;
    setWaterLighting(this.waterCover.uniforms,lighting);
    for (const sector of this.scenery.values()) for (const layer of sector.layers) {
      if (layer.kind === 'water') setWaterLighting(layer.mesh.material.uniforms,lighting);
    }
  }

  updateLayerVisibility(layer) {
    layer.mesh.visible = !layer.fullyCovered && !layer.fogHidden && this.sceneryLayers[SCENERY_COVERAGE[layer.kind]] !== false;
  }

  /** Skip geometry whose closest vertex is already behind opaque fog.
   * This cut never changes scene ownership or resident scenery. */
  cullFoggedScenery(camera, far=Infinity) {
    let skipped=0;
    const limit=far+3;
    const direction=camera.getWorldDirection(this.fogForward);
    const eye=camera.getWorldPosition(this.fogEye);
    for (const {group,layers} of this.scenery.values()) {
      const m=group.matrix.elements;
      const dx=direction.x,dy=direction.y,dz=direction.z;
      const x=dx*m[0]+dy*m[1]+dz*m[2],y=dx*m[4]+dy*m[5]+dz*m[6],z=dx*m[8]+dy*m[9]+dz*m[10];
      const origin=dx*(m[12]-eye.x)+dy*(m[13]-eye.y)+dz*(m[14]-eye.z);
      for (const layer of layers) {
        const {min,max}=layer.mesh.boundingBox??layer.mesh.geometry.boundingBox;
        const front=origin+x*(x>=0?min.x:max.x)+y*(y>=0?min.y:max.y)+z*(z>=0?min.z:max.z);
        const hidden=front>=limit;
        if(hidden)skipped+=layer.triangles;
        if(hidden===Boolean(layer.fogHidden))continue;
        layer.fogHidden=hidden;
        this.updateLayerVisibility(layer);
      }
    }
    this.fogCulledTriangles=skipped;
  }

  scenerySnapshot() {
    const layers = {}, visible = {};
    let triangles = 0, fogCulled=0, coveredBuildingTriangles=0, trees=0;
    const active = this.root.visible && this.sceneryRoot.visible;
    for (const sector of this.scenery.values()) for (const layer of sector.layers) {
      layers[layer.kind] = (layers[layer.kind] ?? 0) + 1;
      if (active && layer.mesh.visible) {
        visible[layer.kind] = (visible[layer.kind] ?? 0) + 1;
        if(layer.buildingIndices)coveredBuildingTriangles+=layer.triangles-layer.mesh.geometry.drawRange.count/3;
      }
      triangles += layer.triangles;
      trees += layer.trees??0;
      if(layer.fogHidden)fogCulled+=layer.triangles;
    }
    const loadedKeys=[],skylineKeys=[];
    for(const [key,sector] of this.scenery)(sector.skyline?skylineKeys:loadedKeys).push(key);
    return {sectors: this.scenery.size, loadedKeys, skylineKeys, layers, visible, triangles,fogCulled,
      coveredBuildingTriangles,buildingIndexBytes:this.buildingIndexBytes,trees,
      bytes: this.sceneryBytes, maxSectors: MAX_SCENERY_SECTORS, maxBytes: MAX_SCENERY_BYTES};
  }

  bounds() { return new THREE.Box3().setFromObject(this.root); }

  remove(key) {
    const record = this.tiles.get(key);
    this.tiles.delete(key);
    record.mesh.removeFromParent();
    record.mesh.geometry.dispose();
    record.mesh.material.dispose();
    record.mask?.dispose();
  }

  removeScenery(key) {
    const record = this.scenery.get(key);
    if (!record) return;
    this.scenery.delete(key);
    this.sceneryBytes -= record.bytes;
    this.buildingIndexBytes -= record.indexCost;
    record.group.removeFromParent();
    for (const layer of record.layers) removeSceneryLayer(layer);
  }

  clear() {
    this.sceneryPreparation=null;
    for (const key of this.tiles.keys()) this.remove(key);
    for (const key of this.scenery.keys()) this.removeScenery(key);
    this.detailedPackets = [];
    if (this.join) {
      this.join.removeFromParent();
      this.join.geometry.dispose();
      this.join.material.dispose();
      this.join = null;
    }
    this.joinAnchor = null;
    this.joinEdges = [];
    this.joinEdgesByPacket = new WeakMap();
    this.emptyMask?.dispose();
    this.emptyMask = null;
    this.root.removeFromParent();
    this.cells = [];
    this.coverageKey = '';
    this.reliefCoverage = [];
    this.reliefCoverageKey = '';
    this.sceneryCoverage.clear();
    this.detailProgress=undefined;
    this.world = null;
  }
}
