const SAMPLE_EVERY=8;
const MAX_PENDING=6;
const MAX_SAMPLES=256;
const MAX_SLOW_CPU_FRAMES=12;

/** Sample asynchronously so measuring the GPU never forces the browser to flush it. */
export class FrameProfile {
  constructor(renderer) {
    this.gl=renderer.getContext();
    this.timer=this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.pending=[];
    this.samples=[];
    this.slowCpuFrames=[];
    this.frames=0;
    this.disjointSamples=0;
  }

  begin(shadows) {
    if(++this.frames%SAMPLE_EVERY!==0)return null;
    const {gl,timer}=this;
    if(timer&&gl.getParameter(timer.GPU_DISJOINT_EXT)){
      this.disjointSamples+=this.pending.length;
      while(this.pending.length)gl.deleteQuery(this.pending.shift().query);
    }
    while(this.pending.length&&gl.getQueryParameter(this.pending[0].query,gl.QUERY_RESULT_AVAILABLE)){
      const sample=this.pending.shift();
      sample.gpuMs=gl.getQueryParameter(sample.query,gl.QUERY_RESULT)/1e6;
      gl.deleteQuery(sample.query);
      delete sample.query;
    }
    const query=timer&&this.pending.length<MAX_PENDING&&!gl.isContextLost()?gl.createQuery():null;
    if(query)gl.beginQuery(timer.TIME_ELAPSED_EXT,query);
    return {start:performance.now(),shadows,query};
  }

  finish(sample, {calls,triangles}) {
    if(!sample)return;
    const {start,shadows,query}=sample;
    const result={cpuMs:performance.now()-start,shadows,calls,triangles};
    if(query){
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      result.query=query;
      this.pending.push(result);
    }
    if(this.samples.length===MAX_SAMPLES)this.samples.shift();
    this.samples.push(result);
  }

  recordCpuFrame(start,prepared,simulated,end) {
    const totalMs=end-start;
    if(totalMs<16)return;
    const frames=this.slowCpuFrames;
    if(frames.length===MAX_SLOW_CPU_FRAMES&&totalMs<=frames.at(-1).totalMs)return;
    frames.push({startTime:start,totalMs,preparationMs:prepared-start,
      simulationMs:simulated-prepared,renderMs:end-simulated});
    frames.sort((a,b)=>b.totalMs-a.totalMs);
    if(frames.length>MAX_SLOW_CPU_FRAMES)frames.pop();
  }

  snapshot() {
    const stats=values=>{
      const sorted=values.sort((a,b)=>a-b);
      return {count:sorted.length,p50:sorted[Math.ceil(sorted.length*.5)-1]??null,
        p95:sorted[Math.ceil(sorted.length*.95)-1]??null,max:sorted.at(-1)??null};
    };
    const subset=shadows=>this.samples.filter(sample=>sample.shadows===shadows);
    const gpu=samples=>stats(samples.flatMap(sample=>Number.isFinite(sample.gpuMs)?[sample.gpuMs]:[]));
    return {
      enabled:true,timer:Boolean(this.timer),discarded:this.disjointSamples,
      drawingWidth:this.gl.drawingBufferWidth,drawingHeight:this.gl.drawingBufferHeight,
      cpuMs:stats(this.samples.map(sample=>sample.cpuMs)),gpuMs:gpu(this.samples),
      gpuWithShadowRefreshMs:gpu(subset(true)),gpuWithoutShadowRefreshMs:gpu(subset(false)),
      calls:stats(this.samples.map(sample=>sample.calls)),triangles:stats(this.samples.map(sample=>sample.triangles)),
      slowCpuFrames:[...this.slowCpuFrames],
    };
  }

  reset() {
    for(const {query} of this.pending)this.gl.deleteQuery(query);
    this.pending.length=0;
    this.samples.length=0;
    this.slowCpuFrames.length=0;
    this.frames=0;
    this.disjointSamples=0;
  }
}
