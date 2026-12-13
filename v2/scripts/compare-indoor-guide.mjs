// Cost per call, excluding floor assembly. This synthetic school has two
// exits and a furnished corridor. Alternate targets to invalidate flood reuse.
import assert from 'node:assert/strict';
import {build} from 'esbuild';

// Resolve the mixed JS and TS graph with the same bundler as the adapter tests.
const bundle=await build({entryPoints:['demo/buildings/interior-zones.mjs'],
  bundle:true,platform:'node',format:'esm',write:false});
const {planZones}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const building={kind:'civic',use:'education',height:4,baseY:0,
  outer:[[-46,0,0],[12,0,0],[12,0,10],[-46,0,10]],holes:[]};
const door=x=>({hinge:[x,0,0],dx:1,dz:0,width:1.6,floor:0});
const plan={...door(0),ceiling:3.75,building,shelter:{program:'school',azimuth:0}};
const floor=planZones(plan,[plan,door(-44)],0,[]);
assert.ok(floor.accessible&&floor.refresh(floor.items));
const a=[0,0,1],b=[-43,0,1];
for(const alternate of [false,true]){
  const times=[];
  for(let i=0;i<36;i++){
    let count=0;
    const start=performance.now();
    for(let n=0;n<256;n++){
      const reverse=alternate&&n%2;
      if(floor.guide(reverse?b:a,reverse?a:b))count++;
    }
    const microseconds=(performance.now()-start)*1000/256;
    assert.equal(count,256);
    if(i>=4)times.push(microseconds);
  }
  times.sort((a,b)=>a-b);
  console.log({alternate,medianUs:(times[15]+times[16])/2,p95Us:times[30]});
}
