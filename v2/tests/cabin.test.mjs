import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Scene, Vector3 } from 'three';
import { engineNote } from '../demo/game/engine-note.mjs';
import { CabinMirror } from '../demo/render/cabin-mirror.mjs';

function mockDisplay(){
  return {
    domElement:{width:1200,height:750},getPixelRatio:()=>1.5,
    getRenderTarget:()=>null,getViewport:v=>v.set(0,0,800,500),getScissor:v=>v.set(3,5,16,22),
    getScissorTest:()=>false,setScissorTest(on){this.clipped=on;},
    setViewport(...args){this.viewport=args[0]?.isVector4?args[0].toArray():args;},
    setScissor(...args){this.scissor=args[0]?.isVector4?args[0].toArray():args;},
    copyFramebufferToTexture(map){this.image=map.image;},
  };
}

test('cabin mirror keeps the left side to the left, limits updates and restores the main scene',()=>{
  const root=new Group(),scene=new Scene();
  const mirror=new CabinMirror(root);
  root.rotation.y=Math.PI/2;
  scene.add(root);
  const shadowMap={autoUpdate:true,needsUpdate:true};
  let renders=0;
  const renderer={
    ...mockDisplay(),shadowMap,
    info:{render:{calls:9,triangles:104}},
    render(world,camera){
      assert.equal(scene,world);
      assert.ok(renderer.clipped);
      assert.deepEqual(renderer.viewport,[0,0,256,112/1.5]);
      assert.equal(root.visible,false);
      assert.equal(shadowMap.needsUpdate,false);
      assert.equal(shadowMap.autoUpdate,false);
      assert.ok(camera.getWorldDirection(new Vector3()).x<-.99);
      renders++;
    },
  };
  assert.deepEqual(mirror.render(renderer,scene,0),{calls:9,triangles:104});
  const [centre,right,left]=mirror.panels;
  assert.ok(right.position.x<0&&left.position.x>0);
  assert.ok(right.geometry.attributes.uv.getX(1)<left.geometry.attributes.uv.getX(0));
  assert.ok(centre.geometry.attributes.uv.getX(0)>.5);
  assert.ok(centre.geometry.attributes.uv.getX(1)<.5);
  assert.deepEqual(renderer.image,{width:384,height:112});
  assert.deepEqual(renderer.viewport,[0,0,800,500]);
  assert.deepEqual(renderer.scissor,[3,5,16,22]);
  assert.equal(renderer.clipped,false);
  assert.deepEqual(shadowMap,{autoUpdate:true,needsUpdate:true});
  assert.equal(root.visible,true);
  mirror.render(renderer,scene,200);
  assert.equal(renders,1);
  mirror.moving=true;
  mirror.render(renderer,scene,250);
  mirror.render(renderer,scene,340);
  assert.equal(renders,3);
  root.visible=false;
  mirror.render(renderer,scene,1000);
  assert.equal(renders,3);
  root.visible=true;
  renderer.render=()=>{throw new Error('test');};
  assert.throws(()=>mirror.render(renderer,scene,1100),/test/);
  assert.equal(renderer.clipped,false);
  assert.deepEqual(renderer.viewport,[0,0,800,500]);
  assert.equal(root.visible,true);
  assert.deepEqual(shadowMap,{autoUpdate:true,needsUpdate:true});
  mirror.dispose();
});

test('each engine has a separate idle, shifts and responds to load',()=>{
  const idle=new Set();
  for(const [body,shift] of [['hatchback',25],['cab',28],['estate',21]]){
    idle.add(engineNote(body,0,0));
    assert.ok(engineNote(body,15,0)<engineNote(body,15,1));
    assert.ok(engineNote(body,shift-1,1)>engineNote(body,shift,1));
    assert.ok(engineNote(body,shift,1)<engineNote(body,shift+1,1));
  }
  assert.equal(idle.size,3);
});

test('parked mirror spends fewer frames in daylight and resumes on movement or darkness',()=>{
  const root=new Group(),mirror=new CabinMirror(root);
  let count=0;
  const renderer={
    ...mockDisplay(),shadowMap:{},info:{render:{calls:1,triangles:2}},
    render(){count++;},
  };
  mirror.moving=false;
  mirror.night=false;
  for(let i=0;i<1000;i+=10)mirror.render(renderer,root,i);
  assert.equal(count,1);
  mirror.night=true;
  for(let i=1000;i<2000;i+=10)mirror.render(renderer,root,i);
  assert.equal(count,6);
  mirror.moving=true;
  for(let i=2000;i<3000;i+=10)mirror.render(renderer,root,i);
  assert.equal(count,18);
  for(let i=0;i<40;i++)mirror.trackFrame(42);
  assert.ok(mirror.slow);
  for(let i=3000;i<4000;i+=10)mirror.render(renderer,root,i);
  assert.equal(count,24);
  for(let i=0;i<50;i++)mirror.trackFrame(16.7);
  assert.equal(mirror.slow,false);
  mirror.dispose();
});

test('the rear view fits smaller buffers without sampling outside the canvas',()=>{
  const root=new Group(),mirror=new CabinMirror(root);
  const renderer={...mockDisplay(),domElement:{width:320,height:180},shadowMap:{},
    info:{render:{calls:1,triangles:2}},render(){}};
  const original=mirror.texture;
  let released=0;
  original.addEventListener('dispose',()=>released++);
  mirror.render(renderer,root,100);
  assert.equal(released,1);
  assert.equal(mirror.material.map,mirror.texture);
  assert.equal(renderer.image.width,312);
  assert.equal(renderer.image.height,91);
  assert.equal(mirror.texture.colorSpace,'');
  assert.equal(mirror.material.defines.DECODE_VIDEO_TEXTURE,1);
  mirror.dispose();
});
