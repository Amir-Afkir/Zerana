import { Vector3 } from 'three';

const CAPACITY = 8;
const DURATION_MS = 360;
const IMMEDIATE_RANGE_METERS = 18;

// The far and near meshes use the same threshold. At a given pixel only
// one representation can draw, even when their depths differ.
export const detailDither = `
  float detailThreshold() {
    const mat4 bayer = mat4(0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.);
    ivec2 pixel = ivec2(mod(floor(gl_FragCoord.xy),4.));
    return (bayer[pixel.x][pixel.y]+.5)/16.;
  }
`;

const tileKey = ({level,x,y}) => `${level}/${x}/${y}`;

function isNear(cell, foot) {
  const matrix = cell.root.matrix.elements;
  const x = matrix[12], z = matrix[14];
  const {min,max} = cell.packet.bounds;
  const dx = Math.max(x+min[0]-foot[0],foot[0]-x-max[0],0);
  const dz = Math.max(z+min[2]-foot[2],foot[2]-z-max[2],0);
  return dx*dx+dz*dz < IMMEDIATE_RANGE_METERS**2;
}

/** Present only distant, newly visible details gradually. Collision admission
 * and the terrain mesh do not depend on these render uniforms. */
export class DetailReveal {
  constructor() {
    this.applied = new WeakSet();
    this.presented = new WeakSet();
    this.active = new Map();
    this.progress = new Map();
    this.uniforms = {
      detailRevealCount: {value:0},
      detailRevealTiles: {value:Array.from({length:CAPACITY},()=>new Vector3())},
    };
  }

  settled(detail) {
    return this.presented.has(detail) && !this.active.has(detail);
  }

  apply(material) {
    if (!material?.isMaterial || material.isShaderMaterial || this.applied.has(material)) return;
    this.applied.add(material);
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key+'/detail-reveal';
    material.onBeforeCompile = (shader,renderer) => {
      compile.call(material,shader,renderer);
      Object.assign(shader.uniforms,this.uniforms);
      shader.vertexShader = `uniform int detailRevealCount;
        uniform vec3 detailRevealTiles[${CAPACITY}];
        varying float vDetailReveal;
      `+shader.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
        vDetailReveal=1.;
        for(int i=0;i<${CAPACITY};i++){
          if(i>=detailRevealCount)break;
          vec3 tile=detailRevealTiles[i];
          if(all(lessThan(abs(modelMatrix[3].xz-tile.xy),vec2(.1)))) {
            vDetailReveal=tile.z;
            break;
          }
        }
      `);
      shader.fragmentShader = 'varying float vDetailReveal;\n'+detailDither+shader.fragmentShader.replace(
        '#include <clipping_planes_fragment>',`#include <clipping_planes_fragment>
        if(vDetailReveal<1. && vDetailReveal<detailThreshold()) discard;`);
    };
    material.needsUpdate = true;
  }

  update(cells, records, foot, now) {
    const enabled = Boolean(foot);
    let changed = false;
    for (const [detail,trial] of this.active) {
      if (enabled && trial.cell.root.visible && records.get(detail.key) === detail) continue;
      this.active.delete(detail);
      changed = this.progress.delete(trial.key) || changed;
    }
    for (const cell of cells) {
      if (!cell.root.visible) continue;
      const key = tileKey(cell.packet.id), detail = records.get('web-mercator/'+key);
      if (detail?.stage !== 'ready' || this.presented.has(detail)) continue;
      this.presented.add(detail);
      if (enabled && this.active.size < CAPACITY && !isNear(cell,foot)) {
        const delay = (cell.packet.id.x+2*cell.packet.id.y)%4*24;
        this.active.set(detail,{cell,key,start:now+delay});
      }
    }

    let count = 0;
    for (const [detail,{cell,key,start}] of this.active) {
      const t = Math.max(0,Math.min(1,(now-start)/DURATION_MS));
      const amount = Math.round(t*t*(3-2*t)*16)/16;
      if (amount === 1 || isNear(cell,foot)) {
        this.active.delete(detail);
        changed = this.progress.delete(key) || changed;
        continue;
      }
      if (this.progress.get(key) !== amount) {
        this.progress.set(key,amount);
        changed = true;
      }
      const matrix = cell.root.matrix.elements;
      this.uniforms.detailRevealTiles.value[count++].set(matrix[12],matrix[14],amount);
    }
    this.uniforms.detailRevealCount.value = count;
    return changed;
  }
}
