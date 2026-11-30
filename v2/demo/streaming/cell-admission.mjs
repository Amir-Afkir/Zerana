import { WaterSurfaceView } from '../render/water-surface-view.mjs';
import { RoadSurfaceView } from '../render/road-surface-view.mjs';
import { TriangleIndex } from '../../src/physics/geometry.ts';

/** One cell, explicit short stages, no secondary scheduler. The caller owns
 * the ready ticket and commits physics/visibility only after this returns true. */
export class CellAdmission {
  constructor(ready, view, measure) {
    this.ready = ready; this.view = view; this.measure = measure;
    this.stage = 'validate'; this.staged = false; this.cancelled = false;
    this.bundle = ready.value;this.roads=new RoadSurfaceView(view);this.roadHandle=null;this.waterView=new WaterSurfaceView(view);this.waterHandle=null;
    this.validator = this.bundle.colliderIndex ? null : TriangleIndex.adopt(
      this.bundle.collider, this.bundle.packet.positions, this.bundle.packet.indices);
    const road=this.bundle.roadSurface;
    this.streetValidator=this.bundle.streetCollider&&!this.bundle.streetIndex
      ?TriangleIndex.adopt(this.bundle.streetCollider,road.positions,road.walkableIndices):null;
  }
  advance(deadline) {
    do {
      const stage = this.stage;
      if (this.advanceStage(deadline)) return true;
      if (this.stage === stage || this.stage.startsWith('waiting') || stage.endsWith('upload')) return false;
    } while (performance.now() < deadline);
    return false;
  }
  advanceStage(deadline) {
    const start = performance.now(), stage = this.stage;
    try {
      if (this.cancelled) return false;
      if (this.error) throw this.error;
      if (stage === 'validate') {
        if (this.validator) {
          let result;
          do { result = this.validator.next(); } while (!result.done && performance.now() < deadline);
          if (!result.done) return false;
          this.bundle.colliderIndex = result.value;
          this.validator = null;
        }
        if(this.streetValidator){
          let result;
          do{result=this.streetValidator.next();}while(!result.done&&performance.now()<deadline);
          if(!result.done)return false;
          this.bundle.streetIndex=result.value;
          this.streetValidator=null;
        }
        this.stage = 'mesh';
      } else if (stage === 'mesh') {
        this.view.addCell(this.bundle.packet, this.bundle.texture, {visible:false,landCover:this.bundle.landCover});
        this.staged = true; this.stage = 'shader';
      } else if (stage === 'shader') {
        this.stage = 'waiting-shader';
        Promise.resolve(this.view.compileCell(this.bundle.packet.id)).then(() => {
          if (!this.cancelled) this.stage = 'upload';
        }).catch(() => { if (!this.cancelled) this.error = new Error('STREAM_SHADER_ERROR'); });
      } else if (stage === 'upload') {
        this.view.warmCell(this.bundle.packet.id); this.stage = this.bundle.roadSurface?'road-mesh':this.bundle.water?.triangleCount?'water-mesh':'commit';
      } else if(stage==='road-mesh'){
        this.roadHandle=this.roads.stage(this.view.findCell(this.bundle.packet.id),this.bundle.roadSurface);this.stage='road-shader';
      } else if(stage==='road-shader'){
        this.stage='waiting-road-shader';
        Promise.resolve(this.roads.compile(this.roadHandle)).then(()=>{if(!this.cancelled)this.stage='road-upload';})
          .catch(()=>{if(!this.cancelled)this.error=new Error('ROAD_SURFACE_SHADER');});
      } else if(stage==='road-upload'){
        this.roads.warm(this.roadHandle);this.roads.commit(this.roadHandle);this.stage=this.bundle.water?.triangleCount?'water-mesh':'commit';
      } else if(stage==='water-mesh'){
        this.waterHandle=this.waterView.stage(this.view.findCell(this.bundle.packet.id),this.bundle.water);this.stage='water-shader';
      } else if(stage==='water-shader'){
        this.stage='waiting-water-shader';
        Promise.resolve(this.waterView.compile(this.waterHandle)).then(()=>{if(!this.cancelled)this.stage='water-upload';})
          .catch(()=>{if(!this.cancelled)this.error=new Error('HYDRO_WATER_SHADER');});
      } else if(stage==='water-upload'){
        this.waterView.warm(this.waterHandle);this.waterView.commit(this.waterHandle);this.stage='commit';
      }
      return this.stage === 'commit';
    } finally {
      if (!stage.startsWith('waiting')) this.measure(stage, performance.now() - start);
    }
  }
  finish() { this.staged = false; this.cancelled = true; this.validator = null; this.streetValidator=null; }
  cancel() {
    this.cancelled = true; this.validator = null; this.streetValidator=null;
    this.roads.remove(this.roadHandle);this.roadHandle=null;this.waterView.remove(this.waterHandle);this.waterHandle=null;
    if (this.staged) this.view.removeCell(this.bundle.packet.id);
    this.staged = false;
  }
}
