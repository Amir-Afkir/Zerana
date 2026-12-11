import test from 'node:test';
import assert from 'node:assert/strict';
import { RadianceQuality } from '../demo/render/radiance/quality.mjs';

function simulate(policy){
  let time=0;
  return (ms,windows=1)=>{
    for(let i=0;i<36*windows;i++)policy.observe(ms,time+=ms);
    return policy.settings.name;
  };
}

test('volumetric quality ignores a short spike, reduces sustained load and recovers with hysteresis',()=>{
  const policy=new RadianceQuality();
  const frames=simulate(policy);
  assert.equal(frames(32),'high');
  assert.equal(frames(16),'high');
  assert.equal(frames(32,2),'balanced');
  assert.equal(frames(35,2),'economy');
  assert.equal(frames(16,3),'economy');
  assert.equal(frames(16,2),'balanced');
  assert.equal(frames(16,5),'high');
});

test('manual volumetric quality stays pinned during slow frames and scene resets',()=>{
  const policy=new RadianceQuality('balanced');
  assert.equal(simulate(policy)(40,10),'balanced');
  policy.clear();
  assert.equal(policy.settings.width,72);
});
